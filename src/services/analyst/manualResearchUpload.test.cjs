'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { manualStanceEvents, parseManualUpload } = require('./manualResearchUpload.cjs');
const { MANUAL_SHORT_SLOT, foldStanceEvents, scanHoldings, securityCalls } = require('./stanceBook.cjs');

const MOVERS = ['TOP DAILY MOVERS', 'NBIS', 'Nebius Group', 'Signal Strength', '$101.20 -6.1%',
  'MARA', 'MARA Holdings', 'Investing Ideas', 'Signal Strength', 'Short $11.02 -4.0%',
  'EFX', 'Equifax', 'Signal Strength', '$240.00 +3.0%', 'KO', 'Coca-Cola', 'Signal Strength', 'Long $70.00 +2.0%',
  'ZZZ', 'Other Co', 'Investing Ideas', '$5.00 +9.0%'].join('\n');
const CSV = ['Ticker,Name,Position,Product,Entry Date,Trend Range Low,Trend Range High,Trend Downside %,Trend Upside %',
  'XLV,Health Care Select Sector SPDR,Long,ETF Pro,2026-07-01,140.00,155.00,-3,4',
  'PBD,Invesco Global Clean Energy,Short,ETF Pro,2026-06-15,,,,',
  'TLT,iShares 20+ Year Treasury,Long,"ETF Pro, Portfolio Solutions",2026-09-01,88,95,-2,3',
  'PRMB,Primo Brands,Long,Investing Ideas,2026-10-01,20,30,-5,5'].join('\n');
const note = (text, publicationDate = '2026-12-01') => ({ text, publicationDate, createdAt: `${publicationDate}T15:00:00Z`, sourceUri: `note://manual/${text.length}` });
const now = new Date('2026-12-01T18:00:00Z');
const membership = (ticker, marketDate) => ({ entityType: 'ticker', entityId: ticker, productKey: 'signal-strength', eventType: 'signal_strength_membership',
  fieldPath: 'data.signals[0]', excerpt: JSON.stringify({ ticker, entryDate: '2026-10-01' }), marketDate, publishedAt: `${marketDate}T12:00:00Z`,
  sourceMessageId: `m-${marketDate}`, qualityStatus: 'validated' });
const etfPro = (ticker, phrase, marketDate) => ({ entityType: 'ticker', entityId: ticker, productKey: 'etf-pro', eventType: 'etf_pro_change', fieldPath: 'data.changes[0]',
  excerpt: phrase, marketDate, publishedAt: `${marketDate}T12:00:00Z`, sourceMessageId: `e-${ticker}`, qualityStatus: 'validated' });

test('every printed row becomes a Manual Text Entry ledger row, as printed', () => {
  assert.equal(parseManualUpload(MOVERS).rows.length, 5);
  const events = manualStanceEvents([note(MOVERS), note(CSV), note('just some prose'), { text: MOVERS }]);
  assert.deepEqual(events.map(event => [event.entityId, event.productKey, event.eventType, JSON.parse(event.excerpt).kind, JSON.parse(event.excerpt).side]), [
    ['NBIS', 'manual-text-entry', 'manual_listing', 'movers', null], ['MARA', 'manual-text-entry', 'manual_listing', 'movers', 'SHORT'],
    ['EFX', 'manual-text-entry', 'manual_listing', 'movers', null], ['KO', 'manual-text-entry', 'manual_listing', 'movers', 'LONG'], ['ZZZ', 'manual-text-entry', 'manual_listing', 'movers', null],
    ['XLV', 'manual-text-entry', 'manual_listing', 'positions', 'LONG'], ['PBD', 'manual-text-entry', 'manual_listing', 'positions', 'SHORT'],
    ['TLT', 'manual-text-entry', 'manual_listing', 'positions', 'LONG'], ['PRMB', 'manual-text-entry', 'manual_listing', 'positions', 'LONG']]);
});

test('a manual entry fills an empty list, never replaces or contradicts an emailed call, and lasts the day', () => {
  const emailed = [membership('EFX', '2026-11-30'), etfPro('TLT', 'ADD LONG', '2026-11-03'), etfPro('PBD', 'REMOVE SHORT', '2026-11-20')];
  const manual = manualStanceEvents([note(MOVERS), note(CSV)]);
  const { book } = foldStanceEvents(null, [...manual, ...emailed], now);
  assert.equal(book.tickers.NBIS[MANUAL_SHORT_SLOT].stance, 'SHORT');
  assert.equal(book.tickers.MARA[MANUAL_SHORT_SLOT].label, 'Daily Movers');
  assert.equal(book.tickers.EFX[MANUAL_SHORT_SLOT], undefined, 'on the emailed long list: a long mover, not a short');
  assert.equal(book.tickers.XLV['etf-pro:long'].manual, true);
  assert.equal(book.tickers.XLV['etf-pro:long'].since, '2026-07-01');
  assert.equal(book.tickers.TLT['etf-pro:long'].manual, undefined, 'the emailed listing stays');
  assert.equal(book.tickers.PBD['etf-pro:short'].stance, 'EXIT_SHORT', 'an emailed removal is not overwritten');
  assert.deepEqual(securityCalls(book, 'NBIS').map(call => [call.product, call.action, call.date, call.standing]), [['Signal Strength', 'SHORT', '2026-12-01', true]]);
  const scanned = scanHoldings(book, [{ symbol: 'NBIS', quantity: -10 }, { symbol: 'MARA', quantity: 5 }]);
  assert.equal(scanned[0].supporting[0].productLabel, 'Signal Strength Shorts');
  assert.equal(scanned[1].opposing[0].slot, MANUAL_SHORT_SLOT);
  // Replayed the same day it changes nothing; the next New York day it is gone, history included.
  assert.equal(foldStanceEvents(book, manual, new Date('2026-12-02T03:00:00Z')).changed, false);
  const next = foldStanceEvents(book, manual, new Date('2026-12-02T15:00:00Z')).book;
  assert.equal(next.tickers.NBIS, undefined);
  assert.equal(next.tickers.XLV, undefined);
  assert.equal(next.history.NBIS, undefined);
  assert.equal(next.tickers.TLT['etf-pro:long'].stance, 'LONG');
});

test('a stored ledger row reads the same as the local note, and another product cannot pose as it', () => {
  const stored = { entityType: 'ticker', entityId: 'NBIS', productKey: 'manual-text-entry', eventType: 'manual_listing', fieldPath: 'data.rows[0]', matchType: 'structured_membership',
    excerpt: JSON.stringify({ kind: 'movers', name: 'Nebius Group', products: ['signal-strength'], side: null, ticker: 'NBIS' }), marketDate: '2026-12-01',
    publishedAt: '2026-12-01T15:00:00+00:00', contentSha256: 'a'.repeat(64), qualityStatus: 'validated', direction: null };
  const { book } = foldStanceEvents(null, [stored], now);
  assert.equal(book.tickers.NBIS[MANUAL_SHORT_SLOT].sourceUri, `note://manual/${'a'.repeat(64)}`);
  assert.equal(book.tickers.NBIS[MANUAL_SHORT_SLOT].product, 'signal-strength');
  assert.equal(book.tickers.KO, undefined);
  assert.deepEqual(foldStanceEvents(null, [{ ...stored, productKey: 'signal-strength' }, { ...stored, eventType: 'mention' }, { ...stored, contentSha256: undefined }], now).book.tickers, {});
});
