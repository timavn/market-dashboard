import { useCallback, useEffect, useRef, useState } from 'react';
import { useDashboardResource } from './useDashboardResource';
import { MarketDataService } from '../services/api/marketDataService';
import { loadSelectedAccount, saveSelectedAccount, saveIbkrAccounts } from '../constants/ibkrAccountStorage';
import { getIbkrConnectionDisplay, getPreferredIbkrAccount } from '../utils/ibkrConnectionStatus';
import { PORTFOLIO_POLL_MS, PROVIDER_STATUS_POLL_MS, PROVIDER_STATUS_POLL_OFFLINE_MS, PROVIDER_STATUS_TIMEOUT_MS, PORTFOLIO_REQUEST_TIMEOUT_MS, PORTFOLIO_LIVE_MAX_AGE_MS } from '../constants/dashboardResourceTiming';

const withTimeout = (promise, timeoutMs, label) => new Promise((resolve, reject) => {
  const timeoutId = setTimeout(() => {
    const error = new Error(`${label} timed out after ${timeoutMs}ms`);
    error.code = 'ETIMEDOUT';
    reject(error);
  }, timeoutMs);

  promise.then(
    (value) => {
      clearTimeout(timeoutId);
      resolve(value);
    },
    (error) => {
      clearTimeout(timeoutId);
      reject(error);
    },
  );
});

// Provider status is polled every few seconds and each payload carries new
// timestamps and diagnostics. Rendering reads only whether each provider is
// connected and why not, so the state object is replaced only when that
// changes. Otherwise every poll would re-render the whole dashboard. The
// timestamps in state are therefore those of the poll that last changed it.
const providerStatusDisplayKey = (status) => {
  const ibkr = status?.ibkr || {};
  const portfolio = status?.portfolio || {};
  const portfolioIbkr = portfolio.ibkr || {};
  return JSON.stringify([
    status?.unavailable === true, status?.error ?? null, status?.status ?? null,
    status?.statusRefreshDelayed === true, status?.statusRefreshError ?? null,
    status?.providerStatusWarnings ?? null,
    ibkr.connected ?? null, ibkr.status ?? null, ibkr.errorCode ?? null, ibkr.error ?? null,
    ibkr.message ?? null, ibkr.accounts ?? null, ibkr.connectionGeneration ?? null,
    ibkr.lastQuoteAvailability ?? null, ibkr.streamMode ?? null, ibkr.streamMessage ?? null,
    ibkr.accountCoverageStatus ?? null,
    status?.yahoo?.connected ?? null, status?.yahoo?.status ?? null,
    portfolio.dataSource ?? null,
    portfolioIbkr.connected ?? null, portfolioIbkr.status ?? null, portfolioIbkr.errorCode ?? null,
    portfolioIbkr.accounts ?? null, portfolioIbkr.portfolioVerified ?? null,
    portfolioIbkr.portfolioStatus ?? null, portfolioIbkr.portfolioErrorCode ?? null,
    portfolioIbkr.portfolioMessage ?? null, portfolioIbkr.portfolioPositionCount ?? null,
    portfolioIbkr.accountCoverageStatus ?? null,
  ]);
};

const sameProviderStatusDisplay = (previous, next) => Boolean(
  previous && next && providerStatusDisplayKey(previous) === providerStatusDisplayKey(next)
);

const sameConnectionDisplay = (previous, next) => {
  if (!previous || !next) return previous === next;
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  for (const key of keys) if (!Object.is(previous[key], next[key])) return false;
  return true;
};

const isConnectedProviderStatus = (status) => Boolean(
  status?.ibkr?.connected ||
  status?.ibkr?.status === 'connected' ||
  status?.portfolio?.ibkr?.connected ||
  status?.portfolio?.ibkr?.status === 'connected',
);

const isRejectedPortfolioResponse = (snapshot) => (
  snapshot?.dataSource === 'ibkr_offline'
  || (
    snapshot?.dataSource === 'ibkr_api'
    && snapshot?.liveSessionVerified !== true
  )
  || snapshot?.dataSource !== 'ibkr_api'
  || snapshot?.fromCache !== false
  || snapshot?._cache?.stale === true
);

const validateLivePortfolioSnapshot = (snapshot, expectedAccount) => {
  const reportedAccount = String(snapshot?.accountId || '').trim();
  if (
    !snapshot
    || typeof snapshot !== 'object'
    || isRejectedPortfolioResponse(snapshot)
    || (expectedAccount && reportedAccount !== expectedAccount)
    || !snapshot.fetchedAt
    || !snapshot.socketVerifiedAt
  ) {
    throw Object.assign(
      new Error(
        snapshot?.dataSource === 'ibkr_offline'
          ? 'IBKR is disconnected; the live portfolio is unavailable.'
          : 'The portfolio response was not verified live account data.',
      ),
      {
        code: snapshot?.dataSource === 'ibkr_offline'
          ? 'PORTFOLIO_GATEWAY_OFFLINE'
          : expectedAccount && reportedAccount && reportedAccount !== expectedAccount
            ? 'PORTFOLIO_ACCOUNT_MISMATCH'
            : 'PORTFOLIO_RESPONSE_UNVERIFIED',
        liveInvalidation: true,
      },
    );
  }
  return snapshot;
};

export function useDashboardPortfolio({ surfaceActive }) {
  const [selectedAccount, setSelectedAccount] = useState(() => loadSelectedAccount());

  const loadPortfolio = useCallback(() => withTimeout(
    MarketDataService.getPortfolio({ account: selectedAccount || undefined }),
    PORTFOLIO_REQUEST_TIMEOUT_MS,
    'Portfolio refresh',
  ), [selectedAccount]);

  const validatePortfolio = useCallback(
    (snapshot) => validateLivePortfolioSnapshot(snapshot, selectedAccount),
    [selectedAccount],
  );

  const portfolioResource = useDashboardResource('portfolio', {
    accountId: selectedAccount,
  }, {
    fetcher: loadPortfolio,
    validate: validatePortfolio,
    getObservedAt: (snapshot) => snapshot.fetchedAt,
    maxAgeMs: PORTFOLIO_LIVE_MAX_AGE_MS,
    pollIntervalMs: PORTFOLIO_POLL_MS,
    enabled: Boolean(selectedAccount),
    active: true,
    pollWhenHidden: true,
    pollWhenDocumentHidden: false,
    invalidateOnScopeChange: true,
    core: true,
    expectedScope: selectedAccount,
    getScope: (snapshot) => snapshot.accountId,
    expiredCode: 'PORTFOLIO_SNAPSHOT_EXPIRED',
    expiredMessage: 'The last verified live portfolio snapshot expired.',
  });

  const portfolioData = selectedAccount ? portfolioResource.data : null;

  const portfolioLoading = Boolean(
    selectedAccount && portfolioResource.initialLoading && !portfolioData
  );

  const portfolioRefreshing = Boolean(selectedAccount && portfolioResource.refreshing);

  const refreshPortfolioResource = portfolioResource.refresh;

  const ibkrAccountsRef = useRef([]);

  const selectedAccountRef = useRef(loadSelectedAccount());

  const [ibkrConnection, setIbkrConnectionState] = useState(null);

  const [providerStatus, setProviderStatusState] = useState(null);

  // The last value handed to React. An unchanged poll returns before any
  // state update is scheduled, so it costs no render at all.
  const publishedProviderStatusRef = useRef(null);
  const publishedConnectionRef = useRef(null);
  const setProviderStatus = useCallback((next) => {
    if (sameProviderStatusDisplay(publishedProviderStatusRef.current, next)) return;
    publishedProviderStatusRef.current = next;
    setProviderStatusState(next);
  }, []);
  const setIbkrConnection = useCallback((next) => {
    if (sameConnectionDisplay(publishedConnectionRef.current, next)) return;
    publishedConnectionRef.current = next;
    setIbkrConnectionState(next);
  }, []);

  const ibkrConnectionRef = useRef(null);

  const lastGoodProviderStatusRef = useRef(null);

  const providerStatusInFlightRef = useRef(null);

  const fetchPortfolio = useCallback((accountId) => {
    const requestedAccount = String(accountId || '').trim();
    if (
      requestedAccount
      && selectedAccountRef.current
      && requestedAccount !== selectedAccountRef.current
    ) {
      return Promise.resolve(null);
    }
    return refreshPortfolioResource();
  }, [refreshPortfolioResource]);

  const handleAccountChange = useCallback((accountId) => {
    saveSelectedAccount(accountId);
    selectedAccountRef.current = accountId || '';
    setSelectedAccount(accountId);
    // The account-scoped resource key changes on the next render, so the old
    // account snapshot can never be exposed while the new read is in flight.
    return Promise.resolve(null);
  }, []);

  const refreshProviderStatus = useCallback(async () => {
    if (providerStatusInFlightRef.current) return providerStatusInFlightRef.current;
    const request = (async () => {
      try {
        const status = await withTimeout(
          MarketDataService.getProviderStatus(),
          PROVIDER_STATUS_TIMEOUT_MS,
          'Provider status',
        );
        if (isConnectedProviderStatus(status)) {
          lastGoodProviderStatusRef.current = { status, at: Date.now() };
        } else {
          // IBKR answered that it is offline: an earlier connected reading no
          // longer stands, and the book is re-read now instead of at its next poll.
          const wasConnected = Boolean(lastGoodProviderStatusRef.current);
          lastGoodProviderStatusRef.current = null;
          if (wasConnected && selectedAccountRef.current) void Promise.resolve(refreshPortfolioResource()).catch(() => {});
        }
        setProviderStatus(status);
        const list = status?.ibkr?.accounts || status?.portfolio?.ibkr?.accounts || [];
        if (Array.isArray(list) && list.length > 0) {
          ibkrAccountsRef.current = list;
          saveIbkrAccounts(list);
        }
        setIbkrConnection(getIbkrConnectionDisplay({ status, error: null }));
        return status;
      } catch (err) {
        // A late answer keeps the last connected status only while the book
        // read beside it could still be live.
        const lastGood = lastGoodProviderStatusRef.current;
        const lastGoodStatus = lastGood && Date.now() - lastGood.at <= PORTFOLIO_LIVE_MAX_AGE_MS ? lastGood.status : null;
        if (lastGoodStatus && (err?.code === 'ETIMEDOUT' || /timed out/i.test(err?.message || ''))) {
          const delayedStatus = {
            ...lastGoodStatus,
            statusRefreshDelayed: true,
            statusRefreshError: err.message,
            statusRefreshDelayedAt: new Date().toISOString(),
          };
          setProviderStatus(delayedStatus);
          const delayedConnection = getIbkrConnectionDisplay({ status: delayedStatus, error: null });
          setIbkrConnection({
            ...delayedConnection,
            label: 'Status delayed',
            title: 'The last IBKR status check timed out; showing the last connected status',
            statusRefreshDelayed: true,
            statusRefreshError: err.message,
            statusRefreshDelayedAt: delayedStatus.statusRefreshDelayedAt,
          });
          return delayedStatus;
        }
        setProviderStatus({
          unavailable: true,
          error: err.message || 'Provider status unavailable',
          responseTimestamp: new Date().toISOString(),
          ibkr: { connected: false, status: 'offline' },
        });
        setIbkrConnection(getIbkrConnectionDisplay({ status: null, error: err.message }));
        throw err;
      }
    })().finally(() => {
      if (providerStatusInFlightRef.current === request) providerStatusInFlightRef.current = null;
    });
    providerStatusInFlightRef.current = request;
    return request;
  }, [refreshPortfolioResource, setIbkrConnection, setProviderStatus]);

  const resolvePortfolioAccount = useCallback((status = null) => {
    const explicit = selectedAccountRef.current || selectedAccount || '';
    if (status) {
      return getPreferredIbkrAccount(status, explicit) || undefined;
    }
    if (explicit) {
      return explicit;
    }
    return ibkrAccountsRef.current[0] || undefined;
  }, [selectedAccount]);

  useEffect(() => {
    ibkrConnectionRef.current = ibkrConnection;
  }, [ibkrConnection]);

  useEffect(() => {
    selectedAccountRef.current = selectedAccount || '';
  }, [selectedAccount]);

  const pollingFnsRef = useRef({});

  pollingFnsRef.current = {
    handleAccountChange,
    refreshProviderStatus,
    resolvePortfolioAccount,
  };

  useEffect(() => {
    if (!surfaceActive) return undefined;
    let cancelled = false;
    let statusTimeout = null;
    let running = false;
    let suspended = Boolean(document.hidden);

    const scheduleStatusPoll = () => {
      if (cancelled || document.hidden) return;
      const delay = ibkrConnectionRef.current?.connected
        ? PROVIDER_STATUS_POLL_MS
        : PROVIDER_STATUS_POLL_OFFLINE_MS;
      statusTimeout = setTimeout(load, delay);
    };
    const load = async () => {
      if (cancelled || document.hidden || running) return;
      running = true;
      try {
        const status = await pollingFnsRef.current.refreshProviderStatus();
        if (cancelled) return;
        const acct = pollingFnsRef.current.resolvePortfolioAccount(status);
        if (acct && acct !== selectedAccountRef.current) {
          await pollingFnsRef.current.handleAccountChange(acct);
        }
      } catch {
        // Provider health decorates connection state. The independently keyed
        // portfolio resource owns its own availability and refresh lifecycle.
      } finally {
        running = false;
        scheduleStatusPoll();
      }
    };
    const handleVisibilityChange = () => {
      const hidden = Boolean(document.hidden);
      if (suspended === hidden) return;
      suspended = hidden;
      clearTimeout(statusTimeout);
      statusTimeout = null;
      if (!document.hidden) void load();
    };

    void load();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      cancelled = true;
      clearTimeout(statusTimeout);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
    // Polling callbacks are read from pollingFnsRef so UI state changes do not
    // tear down and recreate the dashboard's background refresh loops.
  }, [surfaceActive]);

  return { selectedAccount, portfolioData, portfolioLoading, portfolioRefreshing, ibkrConnection, providerStatus, fetchPortfolio, handleAccountChange, refreshProviderStatus, resolvePortfolioAccount };
}

export default useDashboardPortfolio;
