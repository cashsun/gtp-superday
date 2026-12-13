'use strict';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Arrays print one record per line so list responses stay readable.
const pretty = (body) => (Array.isArray(body)
  ? `[\n${body.map((r) => `  ${JSON.stringify(r)}`).join(',\n')}\n]`
  : JSON.stringify(body, null, 2));

function endpoints(first, last, recent) {
  const date = {
    name: 'date',
    desc: `Optional. YYYY-MM-DD business day from ${first}. Defaults to the latest published value. `
      + "For today, before the market's close, the previous close is returned: check asOfDate.",
  };
  const from = { name: 'from', desc: `Optional. First date, inclusive. Defaults to ${first}.` };
  const to = { name: 'to', desc: 'Optional. Last date, inclusive. Defaults to the latest published date.' };
  return [
    { path: '/api/health', desc: 'Health check.', params: [], example: '/api/health' },
    { path: '/api/indices', desc: 'Level of every index on one date. Indices whose exchange is closed that day are left out.', params: [date], example: '/api/indices' },
    { path: '/api/indices/:ticker', desc: 'Level of one index on one date, in its local currency. 404 on an exchange holiday.', params: [date], example: `/api/indices/SPX?date=${recent}` },
    { path: '/api/indices/:ticker/history', desc: 'Daily levels of one index over a date range, oldest first. Exchange holidays are skipped.', params: [from, to], example: `/api/indices/SX5E/history?from=${recent}` },
    {
      path: '/api/indices/:ticker/holidays',
      desc: 'Trading holidays (weekdays the exchange is closed) for the index, 2025 to 2027, including future dates. Weekends are not listed.',
      params: [{ name: 'from', desc: 'Optional. First date, inclusive.' }, { name: 'to', desc: 'Optional. Last date, inclusive.' }],
      example: `/api/indices/NKY/holidays?from=${last.slice(0, 4)}-01-01&to=${last.slice(0, 4)}-12-31`,
    },
    { path: '/api/fx', desc: 'Every FX rate on one date.', params: [date], example: '/api/fx' },
    { path: '/api/fx/:ticker', desc: 'One FX rate on one date.', params: [date], example: `/api/fx/EURUSD?date=${recent}` },
    { path: '/api/fx/:ticker/history', desc: 'Daily rates of one FX pair over a date range, oldest first.', params: [from, to], example: `/api/fx/USDJPY/history?from=${recent}` },
  ];
}

/** Human-readable API reference. `run(path)` returns the live response body for an example path. */
function renderApiPage({ seed, dates, indices, fx, calendars, closeTimes, now, last }, run) {
  const first = dates[0];
  // Example date: a recent day every market traded and has closed, so examples never show a 404.
  const settled = dates.filter((d) => Object.entries(calendars).every(([code, c]) => !c.holidays[d] && closeTimes[code][d] <= now));
  const recent = settled.at(-3) ?? settled[0] ?? first; // fallbacks only matter at the very start of the data
  const closeOf = (code) => `${calendars[code].close} ${calendars[code].timeZone}`;

  const cards = endpoints(first, last, recent).map((e) => `
    <section class="card">
      <h3><span class="method">GET</span><code>${esc(e.path)}</code></h3>
      <p>${esc(e.desc)}</p>
      ${e.params.length ? `<dl>${e.params.map((p) => `<dt><code>${p.name}</code></dt><dd>${esc(p.desc)}</dd>`).join('')}</dl>` : ''}
      <p class="example">Example: <a href="${esc(e.example)}"><code>${esc(e.example)}</code></a></p>
      <pre>${esc(pretty(run(e.example)))}</pre>
    </section>`).join('');

  const indexRows = Object.entries(indices).map(([t, i]) => `<tr><td><code>${t}</code></td><td>${esc(i.name)}</td><td>${i.currency}</td><td>${esc(calendars[i.calendar].name)}</td><td>${closeOf(i.calendar)}</td></tr>`).join('');
  const fxRows = Object.keys(fx).map((t) => `<tr><td><code>${t}</code></td><td>${t.slice(0, 3)}</td><td>${t.slice(3)}</td><td>1 ${t.slice(0, 3)} = <i>rate</i> ${t.slice(3)}</td></tr>`).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>QIS Mock Market Data API</title>
<style>
  :root { --bg: #17181a; --card: #24262a; --code: #1c1d20; --text: #d8d4cb; --muted: #8e8a83; --accent: #86a682; --link: #93b0cf; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 960px; margin: 0 auto; padding: 40px 20px 64px; }
  h1 { font-size: 24px; margin: 0 0 6px; }
  h2 { font-size: 17px; margin: 40px 0 12px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: .06em; }
  h3 { font-size: 16px; margin: 0 0 6px; display: flex; align-items: center; gap: 10px; }
  p { margin: 6px 0; }
  .meta { color: var(--muted); margin: 0; }
  .meta b { color: var(--text); font-weight: 600; }
  code, pre { font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  .card { background: var(--card); border-radius: 8px; padding: 18px 20px; margin: 0 0 14px; box-shadow: 0 3px 6px rgba(0, 0, 0, .33); }
  .method { font: 600 11px/1 ui-monospace, Menlo, monospace; color: var(--bg); background: var(--accent); border-radius: 4px; padding: 4px 6px; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; margin: 10px 0; }
  dt, dd { margin: 0; }
  dd { color: var(--muted); }
  .example { color: var(--muted); }
  a { color: var(--link); text-decoration: none; border-radius: 3px; }
  a:hover { text-decoration: underline; }
  a:focus-visible { outline: 2px solid var(--link); outline-offset: 0; }
  pre { background: var(--code); border-radius: 6px; padding: 12px 14px; margin: 10px 0 0; overflow-x: auto; max-height: 320px; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: 5px 14px 5px 0; }
  th { color: var(--muted); font-weight: 600; font-size: 13px; }
  ul { margin: 6px 0; padding-left: 20px; }
  li { margin: 4px 0; }
</style>
</head>
<body>
<main>
  <h1>QIS Mock Market Data API</h1>
  <p class="meta">Seed <b>${seed}</b> · data from <b>${first}</b> to <b>${last}</b> · server time <b>${new Date(now).toISOString().slice(0, 16).replace('T', ' ')} UTC</b></p>
  <p class="meta">Mock data, randomly generated. Not real market data.</p>

  <h2>Endpoints</h2>
  <p>All endpoints use GET and return JSON. Tickers are case-insensitive. Examples below show live responses from this server.</p>
  <p>A day's value is published when its market closes (see the close times below). Until then, a request for today returns the previous close, so always check <code>asOfDate</code>. Dates after the market's current local date return 404.</p>
  ${cards}

  <h2>Indices</h2>
  <section class="card">
    <p>Each level is in the index's own currency. An index has no level on its exchange's holidays.</p>
    <table><thead><tr><th>Ticker</th><th>Name</th><th>Currency</th><th>Exchange calendar</th><th>Close (local)</th></tr></thead><tbody>${indexRows}</tbody></table>
  </section>

  <h2>FX pairs</h2>
  <section class="card">
    <p>FX rates exist for every business day; FX has no holidays. Rates are fixed daily at ${closeOf('FX')} (WM/Reuters 4pm fix). Tickers follow market convention <code>BASEQUOTE</code>: the rate is units of the quote currency per one unit of the base currency. Only the conventional direction is served; <code>/api/fx/USDEUR</code> returns 404.</p>
    <table><thead><tr><th>Ticker</th><th>Base</th><th>Quote</th><th>Meaning</th></tr></thead><tbody>${fxRows}</tbody></table>
  </section>

  <h2>Errors</h2>
  <section class="card">
    <p>Errors return JSON with an <code>error</code> message.</p>
    <ul>
      <li><code>404</code>: unknown ticker or path, a weekend, a date outside the data range, an exchange holiday for that index, or a date later than today in the market's time zone</li>
      <li><code>400</code>: <code>from</code> or <code>to</code> not in YYYY-MM-DD format</li>
      <li><code>405</code>: any method other than GET</li>
    </ul>
  </section>
</main>
</body>
</html>
`;
}

module.exports = { renderApiPage };
