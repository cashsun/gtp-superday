'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../src/server');
const { generateMarketData } = require('../src/marketData');
const indexRef = require('../data/indices.json');
const fxRef = require('../data/fx.json');
const calendars = require('../data/calendars.json');

// Default clock: Monday 2026-12-14 00:00 UTC. No market has closed yet that day, so the latest data is Friday 2026-12-11.
const MONDAY_MIDNIGHT = '2026-12-14T00:00:00Z';
let nowIso = MONDAY_MIDNIGHT;
let server;
let base;

before(async () => {
  server = createServer({ seed: 42, clock: () => new Date(nowIso) });
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

const get = async (path) => {
  const res = await fetch(base + path);
  return [res.status, await res.json()];
};
// GET with the server clock set to `iso`
const getAt = async (iso, path) => {
  nowIso = iso;
  try { return await get(path); } finally { nowIso = MONDAY_MIDNIGHT; }
};

test('dates: business days only, from 2025-01-01 to `until`', () => {
  const { dates } = generateMarketData({ seed: 1, until: '2026-12-13' });
  assert.equal(dates[0], '2025-01-01');
  assert.equal(dates.at(-1), '2026-12-11');
  assert.ok(dates.every((d) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay())));
});

test('same seed gives same data; different seed differs; later start does not change past values', () => {
  const a = generateMarketData({ seed: 7, until: '2026-12-13' });
  assert.deepEqual(generateMarketData({ seed: 7, until: '2026-12-13' }), a);
  assert.notDeepEqual(generateMarketData({ seed: 8, until: '2026-12-13' }).indices.SPX.levels, a.indices.SPX.levels);
  const later = generateMarketData({ seed: 7, until: '2027-03-01' });
  assert.equal(later.indices.SPX.levels['2026-12-11'], a.indices.SPX.levels['2026-12-11']);
  assert.equal(later.fx.USDJPY.rates['2026-06-15'], a.fx.USDJPY.rates['2026-06-15']);
});

test('values stay within a realistic range of their typical level', () => {
  for (let seed = 0; seed < 20; seed++) {
    const { indices, fx } = generateMarketData({ seed, until: '2027-12-31' });
    const check = (values, typical, band, label) => {
      for (const v of Object.values(values)) assert.ok(Math.abs(v / typical - 1) < band, `${label} seed ${seed}: ${v}`);
    };
    for (const [t, r] of Object.entries(indexRef)) check(indices[t].levels, r.typicalLevel, 0.4, t);
    for (const [t, r] of Object.entries(fxRef)) check(fx[t].rates, r.typicalRate, t === 'USDHKD' ? 0.01 : 0.25, t);
  }
});

test('lists 10 indices for latest date', async () => {
  const [status, body] = await get('/api/indices');
  assert.equal(status, 200);
  assert.equal(body.length, 10);
  assert.ok(body.every((i) => i.asOfDate === '2026-12-11' && typeof i.level === 'number'));
});

test('single index by date, case-insensitive', async () => {
  const [status, body] = await get('/api/indices/spx?date=2026-12-07');
  assert.equal(status, 200);
  assert.deepEqual(body, {
    ticker: 'SPX', name: 'S&P 500', currency: 'USD',
    level: server.marketData.indices.SPX.levels['2026-12-07'], asOfDate: '2026-12-07',
  });
});

test('fx pair with base/quote', async () => {
  const [status, body] = await get('/api/fx/EURUSD?date=2026-12-07');
  assert.equal(status, 200);
  assert.deepEqual(body, { ticker: 'EURUSD', base: 'EUR', quote: 'USD', rate: server.marketData.fx.EURUSD.rates['2026-12-07'], asOfDate: '2026-12-07' });
});

test('history returns business days in range, ascending', async () => {
  const [status, body] = await get('/api/indices/SX5E/history?from=2026-12-05&to=2026-12-11');
  assert.equal(status, 200);
  assert.deepEqual(body.map((r) => r.asOfDate), ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']);
  const [, fxAll] = await get('/api/fx/usdjpy/history');
  assert.equal(fxAll.length, server.marketData.dates.filter((d) => d <= '2026-12-11').length);
});

test('every non-USD index currency has an FX pair against USD', async () => {
  const [, idx] = await get('/api/indices');
  const [, pairs] = await get('/api/fx');
  const covered = new Set(pairs.flatMap((p) => [p.base, p.quote]));
  for (const { currency } of idx) assert.ok(covered.has(currency), currency);
});

test('errors: unknown ticker, inverse pair, weekend, bad path, bad range', async () => {
  assert.equal((await get('/api/indices/XYZ'))[0], 404);
  assert.equal((await get('/api/fx/USDEUR'))[0], 404);
  assert.equal((await get('/api/indices/SPX?date=2026-12-12'))[0], 404);
  assert.equal((await get('/api/nope'))[0], 404);
  assert.equal((await get('/indices'))[0], 404); // no /api prefix
  assert.equal((await get('/api/indices/SPX/levels'))[0], 404);
  assert.equal((await get('/api/indices/SPX/history?from=last-week'))[0], 400);
  assert.equal((await get('/api/fx/EURUSD/holidays'))[0], 404); // FX has no holiday calendar
});

test('/ redirects to /api; /api is an HTML page whose every example link works', async () => {
  const root = await fetch(base + '/', { redirect: 'manual' });
  assert.equal(root.status, 302);
  assert.equal(root.headers.get('location'), '/api');

  const res = await fetch(base + '/api');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /S&amp;P 500/);
  const links = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  assert.equal(links.length, 8);
  for (const link of links) assert.equal((await get(link))[0], 200, link);
});

test('calendars: every index has one, each has a time zone and close, every holiday is a weekday, dates sorted', () => {
  for (const r of Object.values(indexRef)) assert.ok(calendars[r.calendar], r.calendar);
  for (const [code, { timeZone, close, holidays }] of Object.entries(calendars)) {
    assert.doesNotThrow(() => new Intl.DateTimeFormat('en-US', { timeZone }), code);
    assert.match(close, /^([01]\d|2[0-3]):[0-5]\d$/, code);
    const days = Object.keys(holidays);
    assert.deepEqual(days, [...days].sort(), code);
    for (const d of days) assert.ok(![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()), `${code} ${d}`);
  }
});

test('holidays endpoint filters by range', async () => {
  const [status, body] = await get('/api/indices/spx/holidays?from=2026-11-01&to=2026-12-31');
  assert.equal(status, 200);
  assert.deepEqual(body, [
    { date: '2026-11-26', name: 'Thanksgiving Day' },
    { date: '2026-12-25', name: 'Christmas Day' },
  ]);
});

test('an index has no level on its holidays; FX still has a rate', async () => {
  const [status, body] = await get('/api/indices/SPX?date=2026-11-26');
  assert.equal(status, 404);
  assert.match(body.error, /Thanksgiving/);

  const [, list] = await get('/api/indices?date=2026-11-26');
  assert.equal(list.length, 7); // SPX, NDX and INDU closed
  assert.ok(!list.some((r) => r.ticker === 'SPX'));

  const [, hist] = await get('/api/indices/SPX/history?from=2026-11-25&to=2026-11-27');
  assert.deepEqual(hist.map((r) => r.asOfDate), ['2026-11-25', '2026-11-27']);

  assert.equal((await get('/api/fx/EURUSD?date=2026-11-26'))[0], 200);
});

test('without a date, a closed index returns its latest available level', async () => {
  // 2026-12-24 is a Thursday; SIX is closed on 2026-12-24 and 2026-12-25
  const s = createServer({ seed: 42, clock: () => new Date('2026-12-26T00:00:00Z') });
  await new Promise((resolve) => s.listen(0, resolve));
  const res = await fetch(`http://localhost:${s.address().port}/api/indices/SMI`);
  s.close();
  assert.equal(res.status, 200);
  assert.equal((await res.json()).asOfDate, '2026-12-23');
});

test('before the close, today returns the previous close; after the close, today is published', async () => {
  const NOON_UTC = '2026-12-14T12:00:00Z'; // Tokyo (06:30Z), Hong Kong and Sydney have closed; Europe, London FX fix and New York have not
  let [status, body] = await getAt(NOON_UTC, '/api/indices/SPX');
  assert.equal(body.asOfDate, '2026-12-11');
  [status, body] = await getAt(NOON_UTC, '/api/indices/SPX?date=2026-12-14');
  assert.equal(status, 200);
  assert.equal(body.asOfDate, '2026-12-11'); // still open: previous business day's close
  assert.equal(body.level, server.marketData.indices.SPX.levels['2026-12-11']);
  [, body] = await getAt(NOON_UTC, '/api/indices/NKY?date=2026-12-14');
  assert.equal(body.asOfDate, '2026-12-14');
  [, body] = await getAt(NOON_UTC, '/api/fx/EURUSD');
  assert.equal(body.asOfDate, '2026-12-11'); // 4pm London fix not yet taken

  const [, list] = await getAt(NOON_UTC, '/api/indices?date=2026-12-14');
  const asOf = Object.fromEntries(list.map((r) => [r.ticker, r.asOfDate]));
  assert.deepEqual(asOf, {
    SPX: '2026-12-11', NDX: '2026-12-11', INDU: '2026-12-11', SX5E: '2026-12-11', DAX: '2026-12-11',
    UKX: '2026-12-11', NKY: '2026-12-14', HSI: '2026-12-14', SMI: '2026-12-11', AS51: '2026-12-14',
  });

  // NYSE closes 16:00 New York = 21:00 UTC in December; published exactly at the close
  assert.equal((await getAt('2026-12-14T20:59:59Z', '/api/indices/SPX'))[1].asOfDate, '2026-12-11');
  assert.equal((await getAt('2026-12-14T21:00:00Z', '/api/indices/SPX'))[1].asOfDate, '2026-12-14');
  assert.equal((await getAt('2026-12-14T16:00:00Z', '/api/fx/EURUSD'))[1].asOfDate, '2026-12-14');
});

test('close times follow daylight saving', async () => {
  // NYSE closes 16:00 New York = 20:00 UTC in July
  assert.equal((await getAt('2026-07-01T19:59:00Z', '/api/indices/SPX'))[1].asOfDate, '2026-06-30');
  assert.equal((await getAt('2026-07-01T20:00:00Z', '/api/indices/SPX'))[1].asOfDate, '2026-07-01');
  // ASX closes 16:10 Sydney = 06:10 UTC in July (05:10 UTC in December)
  assert.equal((await getAt('2026-07-01T06:09:00Z', '/api/indices/AS51'))[1].asOfDate, '2026-06-30');
  assert.equal((await getAt('2026-07-01T06:10:00Z', '/api/indices/AS51'))[1].asOfDate, '2026-07-01');
});

test('history excludes values not yet published', async () => {
  const NOON_UTC = '2026-12-14T12:00:00Z';
  const dates = async (path) => (await getAt(NOON_UTC, path))[1].map((r) => r.asOfDate);
  assert.deepEqual(await dates('/api/indices/SX5E/history?from=2026-12-11'), ['2026-12-11']);
  assert.deepEqual(await dates('/api/indices/NKY/history?from=2026-12-11'), ['2026-12-11', '2026-12-14']);
  assert.deepEqual(await dates('/api/indices/NKY/history?from=2026-12-11&to=2027-12-31'), ['2026-12-11', '2026-12-14']);
});

test('dates after the market\'s local today are 404; local today before the open returns the previous close', async () => {
  let [status, body] = await getAt('2026-12-14T12:00:00Z', '/api/indices/SPX?date=2026-12-15');
  assert.equal(status, 404);
  assert.match(body.error, /yet/);
  // 16:00 UTC Monday = 01:00 Tuesday in Tokyo: Tuesday is today there, market not open yet
  [status, body] = await getAt('2026-12-14T16:00:00Z', '/api/indices/NKY?date=2026-12-15');
  assert.equal(status, 200);
  assert.equal(body.asOfDate, '2026-12-14');
  // no market has reached Wednesday yet
  assert.equal((await getAt('2026-12-14T12:00:00Z', '/api/indices?date=2026-12-16'))[0], 404);
  assert.equal((await getAt('2026-12-14T12:00:00Z', '/api/fx?date=2026-12-16'))[0], 404);
});

test('data range skips holiday closes; /api works before any close', async () => {
  // 2027-01-01 07:00 UTC: Tokyo, Hong Kong and Sydney have passed their close, but all three are on holiday
  const [, body] = await getAt('2027-01-01T07:00:00Z', '/api/indices/SPX?date=2030-01-01');
  assert.equal(body.dataRange.to, '2026-12-31');
  const s = createServer({ seed: 42, clock: () => new Date('2025-01-01T00:00:00Z') });
  await new Promise((resolve) => s.listen(0, resolve));
  const res = await fetch(`http://localhost:${s.address().port}/api`);
  s.close();
  assert.equal(res.status, 200);
});
