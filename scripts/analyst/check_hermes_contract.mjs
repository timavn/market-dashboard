#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import process from 'node:process';
import { WebSocket } from 'ws';

const require = createRequire(import.meta.url);
const { createHermesWire, hermesHttpBase, promptAccepted } = require('../../src/services/analyst/hermesWire.cjs');
const runtime = JSON.parse(readFileSync(new URL('../../config/analyst/hermes-runtime.json', import.meta.url), 'utf8'));

const deep = process.argv.includes('--deep');
const base = process.env.ANALYST_HERMES_URL || 'ws://127.0.0.1:9121/api/ws';
const token = process.env.HERMES_DASHBOARD_SESSION_TOKEN || '';
if (!token) throw new Error('HERMES_DASHBOARD_SESSION_TOKEN is required.');
const url = `${base}${base.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;

// The Analyst is pinned to one Hermes version. A different installed version
// is reported as that, before any protocol error can hide it.
const pinnedVersion = String(runtime.testedHermesVersion || '').split(' ')[0];
let installedVersion = '';
try {
  const status = await fetch(`${hermesHttpBase(base)}/api/status`, { signal: AbortSignal.timeout(5_000) });
  installedVersion = String((await status.json())?.version || '');
} catch {
  installedVersion = '';
}
if (pinnedVersion && installedVersion && installedVersion !== pinnedVersion) {
  process.stderr.write(`HERMES_VERSION_MISMATCH: Hermes is ${installedVersion}; the Analyst is pinned to ${pinnedVersion}. `
    + 'Put Hermes back on the pinned version, or re-test the Analyst on the new one and update config/analyst/hermes-runtime.json.\n');
  process.exit(2);
}

class Client {
  constructor() {
    this.socket = null;
    this.pending = new Map();
    this.listeners = new Set();
    this.nextId = 0;
  }

  async connect() {
    this.wire = createHermesWire({
      request: (method, params, timeoutMs) => this.send(method, params, timeoutMs),
      upstreamUrl: base,
      token,
    });
    this.socket = new WebSocket(url);
    this.socket.on('message', (raw) => {
      const frame = JSON.parse(String(raw));
      if (frame.id != null) {
        const pending = this.pending.get(frame.id);
        if (!pending) return;
        this.pending.delete(frame.id);
        clearTimeout(pending.timer);
        if (frame.error) pending.reject(new Error(frame.error.message));
        else pending.resolve(frame.result);
      } else if (frame.method === 'event') {
        this.wire.noteEvent(frame.params);
        this.listeners.forEach((listener) => listener(frame.params));
      }
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('connect timeout')), 15_000);
      this.socket.once('open', () => { clearTimeout(timer); resolve(); });
      this.socket.once('error', reject);
    });
  }

  request(method, params = {}, timeoutMs = 30_000) {
    return this.wire.request(method, params, timeoutMs);
  }

  send(method, params = {}, timeoutMs = 30_000) {
    const id = `contract-${++this.nextId}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timeout`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  waitFor(predicate, timeoutMs = 180_000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.listeners.delete(listener);
        reject(new Error('event timeout'));
      }, timeoutMs);
      const listener = (event) => {
        if (!predicate(event)) return;
        clearTimeout(timer);
        this.listeners.delete(listener);
        resolve(event);
      };
      this.listeners.add(listener);
    });
  }

  close() {
    this.socket?.close();
  }
}

const evidence = {
  contract: 1,
  checkedAt: new Date().toISOString(),
  deep,
  hermesVersion: installedVersion || null,
  checks: {},
};
const approvedTools = new Set([
  ...runtime.approvedTools.map((name) => `mcp__market_dashboard_analyst__${name}`),
  'skills_list',
  'skill_view',
]);
const expectedTool = 'mcp__market_dashboard_analyst__get_research_coverage';

let client = new Client();
await client.connect();
const listed = await client.request('session.list', { limit: 5 });
if (!Array.isArray(listed.sessions)) throw new Error('session.list response is incompatible.');
evidence.checks.list = true;

const created = await client.request('session.create', {
  source: 'analyst-contract-check',
  // Hermes reopens a session whose title already exists, so each check has its own.
  title: `Analyst contract check ${Date.now()}`,
  follow_profile_config: true,
  hidden: true,
});
if (!created.session_id || !created.stored_session_id) throw new Error('session.create response is incompatible.');
evidence.checks.create = true;

// The session may hold the Analyst's approved tools and nothing else.
const sessionTools = Object.values(created.info?.tools || {}).flat();
const unexpectedTools = sessionTools.filter((name) => !approvedTools.has(name));
if (!sessionTools.length || unexpectedTools.length) {
  throw new Error(`The session's tools are outside the Analyst's approved set: ${unexpectedTools.slice(0, 5).join(', ') || 'none listed'}.`);
}
evidence.checks.toolBoundary = true;

const removeSession = () => client.request('session.delete', { session_id: created.stored_session_id });
try {
const active = await client.request('session.active_list');
if (!Array.isArray(active.sessions)) throw new Error('session.active_list response is incompatible.');
evidence.checks.activeList = true;

const mostRecent = await client.request('session.most_recent');
if (!Object.prototype.hasOwnProperty.call(mostRecent, 'session_id')) {
  throw new Error('session.most_recent response is incompatible.');
}
evidence.checks.mostRecent = true;

const history = await client.request('session.history', { session_id: created.session_id });
if (!Array.isArray(history.messages)) throw new Error('session.history response is incompatible.');
evidence.checks.history = true;

await client.request('session.interrupt', { session_id: created.session_id });
evidence.checks.interrupt = true;

if (deep) {
  const expectedTitle = `Analyst contract check ${created.stored_session_id}`;
  const titled = await client.request('session.title', {
    session_id: created.session_id,
    title: expectedTitle,
  });
  if (titled.title !== expectedTitle) throw new Error('session.title did not persist the requested title.');
  evidence.checks.title = true;

  const started = client.waitFor((event) => (
    event?.type === 'message.start' && event?.session_id === created.session_id
  ));
  const delta = client.waitFor((event) => (
    event?.type === 'message.delta'
    && event?.session_id === created.session_id
    && typeof event?.payload?.text === 'string'
    && event.payload.text.length > 0
  ));
  const completion = client.waitFor((event) => (
    event?.type === 'message.complete' && event?.session_id === created.session_id
  ));
  const toolCompletion = client.waitFor((event) => (
    event?.type === 'tool.complete' && event?.session_id === created.session_id
    && event?.payload?.name === expectedTool && event?.payload?.result != null
  ));
  const accepted = await client.request('prompt.submit', {
    session_id: created.session_id,
    text: 'Call get_research_coverage. After the tool returns, reply with exactly: ANALYST_CONTRACT_READY',
  });
  if (!promptAccepted(accepted)) throw new Error('prompt.submit did not accept the prompt.');
  await started;
  await delta;
  const event = await completion;
  await toolCompletion;
  evidence.checks.toolComplete = true;
  if (!String(event.payload?.text || '').includes('ANALYST_CONTRACT_READY')) {
    throw new Error('message.complete response did not contain the contract marker.');
  }
  const completedHistory = await client.request('session.history', { session_id: created.session_id });
  const toolHistory = completedHistory.messages?.find((message) => (
    message?.role === 'tool' && message?.name === expectedTool
  ));
  if (!toolHistory) throw new Error('The expected MCP tool history was not persisted.');
  evidence.checks.promptStreaming = true;
  evidence.checks.messageStart = true;
  evidence.checks.messageDelta = true;
  evidence.checks.messageComplete = true;
  evidence.checks.mcpToolHistory = true;
}

client.close();
await new Promise((resolve) => setTimeout(resolve, 250));
client = new Client();
await client.connect();
evidence.checks.reconnect = true;

if (deep) {
  const resumed = await client.request('session.resume', {
    session_id: created.stored_session_id,
  });
  if (!resumed.session_id || !Array.isArray(resumed.messages) || resumed.messages.length < 2) {
    throw new Error('session.resume did not restore persisted prompt history.');
  }
  if (!resumed.messages.some((message) => message?.role === 'tool' && (message?.tool_name || message?.name) === expectedTool)) {
    throw new Error('session.resume did not restore persisted MCP tool history.');
  }
  evidence.checks.resume = true;
  evidence.checks.persistence = true;
  evidence.checks.mcpToolResume = true;

}
} catch (error) {
  // A failed check still removes its own session.
  await removeSession().catch(() => {});
  throw error;
}

// Every check removes its own session, deep or not.
const deleted = await removeSession();
if (deleted.deleted !== created.stored_session_id) {
  throw new Error('session.delete did not remove the contract-check session.');
}
evidence.checks.delete = true;

client.close();
process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
