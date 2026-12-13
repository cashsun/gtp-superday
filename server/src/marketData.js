'use strict';

const indexRef = require('../data/indices.json');
const fxRef = require('../data/fx.json');
// Exchange calendars: time zone, daily close time and holidays. FX uses the "FX" calendar (4pm London fix).
// shortcut: holidays are hand-entered for 2025-2027 only; add later years to data/calendars.json before 2028.
const calendars = require('../data/calendars.json');

// Fixed start date: with the same seed, a date always gets the same value, whatever day the server starts.
const FIRST_DATE = '2025-01-01';
const MEAN_REVERSION = 0.02; // daily pull back towards the typical level, so series stay in a realistic range
const HORIZON_DAYS = 400; // generate this far past start-up; the server only serves dates whose close has passed
const DAY_MS = 86400000;

// mulberry32: small seeded PRNG, returns uniform floats in [0, 1)
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// FNV-1a: gives each ticker its own random stream, so series don't depend on each other or on the data length
const hash = (s) => [...s].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261);

// Offset (ms) of a time zone from UTC at instant `ms`, e.g. -4h for America/New_York in summer.
const formatters = new Map();
function tzOffset(ms, timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  const p = Object.fromEntries(formatters.get(timeZone).formatToParts(ms).map((x) => [x.type, x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - (ms - (ms % 1000));
}

/** UTC instant (ms) of a local wall-clock time, e.g. 16:00 in America/New_York on 2026-07-01. DST-aware. */
function zonedTimeToUtc(date, time, timeZone) {
  const wall = Date.parse(`${date}T${time}:00Z`);
  return wall - tzOffset(wall - tzOffset(wall, timeZone), timeZone); // second pass settles DST transitions
}

/** Local calendar date (YYYY-MM-DD) in `timeZone` at instant `ms`. */
const localDate = (ms, timeZone) => new Date(ms + tzOffset(ms, timeZone)).toISOString().slice(0, 10);

function businessDays(from, until) {
  const dates = [];
  for (const d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= until; d.setUTCDate(d.getUTCDate() + 1)) {
    if (d.getUTCDay() % 6 !== 0) dates.push(d.toISOString().slice(0, 10)); // skip Sat (6) and Sun (0)
  }
  return dates;
}

// Mean-reverting random walk on log(level), one step per business day.
function series(seed, ticker, typical, annualVol, dates, decimals) {
  const rand = rng((seed ^ hash(ticker)) >>> 0);
  const sigma = annualVol / Math.sqrt(252);
  const center = Math.log(typical);
  let x = center;
  return Object.fromEntries(dates.map((date) => {
    const z = Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand()); // Box-Muller standard normal
    x += MEAN_REVERSION * (center - x) + sigma * z;
    return [date, Number(Math.exp(x).toFixed(decimals))];
  }));
}

/**
 * Builds the mock data set: closing levels/rates for every business day (Mon-Fri) from FIRST_DATE to `until`
 * (inclusive), plus each calendar's close instant per date. An index has no level on its exchange's holidays;
 * FX has a rate every business day. Whether a value is published yet is decided per request from the close times.
 */
function generateMarketData({ seed, until = new Date(Date.now() + HORIZON_DAYS * DAY_MS).toISOString().slice(0, 10) }) {
  const dates = businessDays(FIRST_DATE, until);
  const indices = Object.fromEntries(Object.entries(indexRef).map(([ticker, r]) => {
    const levels = series(seed, ticker, r.typicalLevel, r.annualVol, dates, 2);
    // Generate across holidays then drop them, so a holiday never shifts the random stream for later dates.
    for (const date of Object.keys(calendars[r.calendar].holidays)) delete levels[date];
    return [ticker, { name: r.name, currency: r.currency, calendar: r.calendar, levels }];
  }));
  const fx = Object.fromEntries(Object.entries(fxRef).map(([ticker, r]) => [ticker, {
    calendar: 'FX',
    rates: series(seed, ticker, r.typicalRate, r.annualVol, dates, 4),
  }]));
  // closeTimes[calendar][date] = UTC ms of that day's close
  const closeTimes = Object.fromEntries(Object.entries(calendars).map(([code, c]) => [code,
    Object.fromEntries(dates.map((d) => [d, zonedTimeToUtc(d, c.close, c.timeZone)]))]));
  return { seed, dates, indices, fx, calendars, closeTimes };
}

module.exports = { generateMarketData, zonedTimeToUtc, localDate, HORIZON_DAYS, DAY_MS };
