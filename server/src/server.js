'use strict';

const http = require('node:http');
const { parseArgs } = require('node:util');
const { generateMarketData, localDate, HORIZON_DAYS, DAY_MS } = require('./marketData');
const { renderApiPage } = require('./apiPage');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function createHandler(data, clock) {
  const { dates, indices, fx, calendars, closeTimes } = data;
  const first = dates[0];

  // null when the index's exchange is closed that day
  const indexRecord = (ticker, date) => {
    const { name, currency, levels } = indices[ticker];
    return levels[date] === undefined ? null : { ticker, name, currency, level: levels[date], asOfDate: date };
  };
  // FX tickers follow market convention BASEQUOTE: rate = units of QUOTE per 1 BASE (EURUSD 1.08 => 1 EUR = 1.08 USD).
  const fxRecord = (ticker, date) => ({ ticker, base: ticker.slice(0, 3), quote: ticker.slice(3), rate: fx[ticker].rates[date], asOfDate: date });
  const sources = {
    indices: [indices, indexRecord, (t) => indices[t].levels],
    fx: [fx, fxRecord, (t) => fx[t].rates],
  };
  // Dates with a value, oldest first, per resource and ticker (holidays already excluded).
  const keys = Object.fromEntries(Object.entries(sources).map(([res, [table, , values]]) => [res,
    Object.fromEntries(Object.keys(table).map((t) => [t, Object.keys(values(t))]))]));

  // Returns [status, body, headers]. A string body is sent as HTML, anything else as JSON.
  function handle(req) {
    if (req.method !== 'GET') return [405, { error: 'Only GET is supported' }];
    const now = clock().getTime();
    const url = new URL(req.url, 'http://localhost');
    const q = (name) => url.searchParams.get(name);
    const [prefix, resource, rawTicker, sub, ...rest] = url.pathname.split('/').filter(Boolean);
    const ticker = rawTicker?.toUpperCase();

    // A value for `date` is published once that day's close has passed in the market's time zone.
    const isClosed = (code, date) => closeTimes[code][date] <= now;
    // Latest published date on or before `date` for a ticker.
    const latestOnOrBefore = (res, t, date) => {
      const code = sources[res][0][t].calendar;
      const list = keys[res][t];
      for (let i = list.length - 1; i >= 0; i--) if (list[i] <= date && isClosed(code, list[i])) return list[i];
      return null;
    };
    // Latest date with any published value (a holiday close publishes nothing). Before any close: the first date.
    const latestAny = () => dates.findLast((d) => Object.entries(closeTimes)
      .some(([code, c]) => !calendars[code].holidays[d] && c[d] <= now)) ?? first;

    if (!prefix) return [302, null, { Location: '/api' }];
    if (prefix !== 'api') return [404, { error: 'Not found. API reference: /api' }];
    if (!resource) {
      return [200, renderApiPage({ ...data, now, last: latestAny() }, (path) => handle({ method: 'GET', url: path })[1])];
    }
    if (resource === 'health' && !ticker) return [200, { status: 'ok' }];
    const validSub = !sub || sub === 'history' || (sub === 'holidays' && resource === 'indices');
    if (!Object.hasOwn(sources, resource) || rest.length || !validSub) {
      return [404, { error: 'Not found. API reference: /api' }];
    }

    const [table, toRecord] = sources[resource];
    if (ticker && !Object.hasOwn(table, ticker)) {
      return [404, { error: `Unknown ticker '${ticker}'`, availableTickers: Object.keys(table) }];
    }

    if (sub) {
      const from = q('from') ?? '0000-01-01';
      const to = q('to') ?? '9999-12-31';
      if (!DATE_RE.test(from) || !DATE_RE.test(to)) return [400, { error: 'from/to must be YYYY-MM-DD' }];
      const inRange = (d) => d >= from && d <= to;
      if (sub === 'holidays') {
        const { holidays } = calendars[indices[ticker].calendar];
        return [200, Object.entries(holidays).filter(([d]) => inRange(d)).map(([date, name]) => ({ date, name }))];
      }
      const code = table[ticker].calendar;
      return [200, keys[resource][ticker].filter((d) => inRange(d) && isClosed(code, d)).map((d) => toRecord(ticker, d))];
    }

    const date = q('date');
    if (date !== null && !dates.includes(date)) {
      return [404, {
        error: `No data for date '${date}'`,
        dataRange: { from: first, to: latestAny() },
        note: 'Data exists for business days (Mon-Fri) only',
      }];
    }

    // One ticker's value on `date` (or its latest), as [status, body].
    const snapshot = (t) => {
      const code = table[t].calendar;
      const cal = calendars[code];
      if (date === null) {
        const d = latestOnOrBefore(resource, t, '9999-12-31');
        return d ? [200, toRecord(t, d)] : [404, { error: `No ${t} data published yet` }];
      }
      if (cal.holidays[date]) return [404, { error: `${t} has no level on ${date}: ${cal.name} closed for ${cal.holidays[date]}` }];
      if (isClosed(code, date)) return [200, toRecord(t, date)];
      const today = localDate(now, cal.timeZone);
      if (date > today) {
        return [404, { error: `No ${t} value for ${date} yet: it is ${today} in ${cal.timeZone}, close is ${cal.close} local time` }];
      }
      // Today, before the close: the market is still open (or not yet open), so serve the previous close.
      const d = latestOnOrBefore(resource, t, date);
      return d ? [200, toRecord(t, d)] : [404, { error: `No ${t} data published yet` }];
    };

    if (ticker) return snapshot(ticker);
    const list = Object.keys(table).map(snapshot).filter(([status]) => status === 200).map(([, body]) => body);
    return list.length || date === null ? [200, list] : [404, { error: `No values published for ${date}` }];
  }

  return handle;
}

function createServer({ seed, clock = () => new Date(), until }) {
  const data = generateMarketData({
    seed,
    until: until ?? new Date(clock().getTime() + HORIZON_DAYS * DAY_MS).toISOString().slice(0, 10),
  });
  const handle = createHandler(data, clock);
  const server = http.createServer((req, res) => {
    let result;
    try {
      result = handle(req);
    } catch (err) { // one bad request must not take the server down mid-interview
      console.error(err);
      result = [500, { error: 'Internal server error' }];
    }
    const [status, body, headers = {}] = result;
    const html = typeof body === 'string';
    res.writeHead(status, { 'Content-Type': html ? 'text/html; charset=utf-8' : 'application/json', ...headers });
    res.end(body === null ? undefined : html ? body : JSON.stringify(body, null, 2));
  });
  server.marketData = data;
  return server;
}

function parseIntArg(name, raw, min, max) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    console.error(`Invalid ${name}: ${raw}`);
    process.exit(1);
  }
  return n;
}

if (require.main === module) {
  const { values } = parseArgs({ options: {
    port: { type: 'string', short: 'p' },
    seed: { type: 'string', short: 's' },
    now: { type: 'string' }, // fixed simulated time, e.g. 2026-12-15T13:00:00Z
  } });
  const port = parseIntArg('port', values.port ?? process.env.PORT ?? 3000, 0, 65535);
  const rawSeed = values.seed ?? process.env.SEED;
  const seed = rawSeed === undefined ? Math.floor(Math.random() * 2 ** 31) : parseIntArg('seed', rawSeed, 0, 2 ** 32 - 1);

  const fixedNow = values.now === undefined ? null : new Date(values.now);
  if (fixedNow && Number.isNaN(fixedNow.getTime())) {
    console.error(`Invalid --now: ${values.now} (use an ISO time such as 2026-12-15T13:00:00Z)`);
    process.exit(1);
  }
  const server = createServer({ seed, ...(fixedNow && { clock: () => fixedNow }) });
  server.listen(port, () => {
    console.log(`Mock market data server listening on http://localhost:${port}`);
    console.log(`API reference: http://localhost:${port}/api`);
    console.log(`Data: business days from ${server.marketData.dates[0]}, each published after its market's close`);
    console.log(`Seed: ${seed}  (start with --seed ${seed} to reproduce this data set)`);
    if (fixedNow) console.log(`Clock: fixed at ${fixedNow.toISOString()}`);
  });
}

module.exports = { createServer };
