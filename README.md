# QIS Mock Market Data API

A small Node.js server with **mock** index levels, FX rates and exchange holidays for the QIS pair-programming exercise. It uses only the Node.js standard library.

> All numbers are randomly generated. They are not real market data.

## Setup

Requires [Node.js](https://nodejs.org/) **18.3 or later**.

```bash
git clone <this-repo-url>
cd gtp-superday/server
npm install
```

Run all commands below from the `server/` folder.

## Start the server

```bash
npm start                    # http://localhost:3000, seed 42
npm start -- --port 4000     # custom port (or -p 4000, or PORT=4000 npm start)
npm start -- --seed 7        # different data (or -s 7)
npm run start:random         # new random seed on every start
npm start -- --now 2026-12-15T13:00:00Z   # pretend it is this time (clock stays fixed)
```

Then open **http://localhost:3000/api** for the API reference: every endpoint with its parameters, a clickable example and the live response.

Stop the server with `Ctrl+C`. Run the tests with `npm test`.

## About the data

- **Seed:** the seed fixes the data. `npm start` always uses seed 42; the server prints the seed it uses, so any run can be reproduced.
- **Dates:** business days (Mon–Fri) from 2025-01-01. With the same seed, a date keeps its value across restarts.
- **Close times:** a day's value appears only after its market closes (for example SPX at 16:00 New York, FX at the 16:00 London fix). Before the close, a request for today returns the previous business day's close, so check `asOfDate`. A running server picks up each new close without a restart for about a year.
- **Holidays:** an index has no level on its exchange's holidays. FX rates exist for every business day. Calendars cover 2025–2027.
- **Values:** random walks that stay near a typical level for each index and FX pair.

To change typical levels, volatilities, close times or holidays, edit the JSON files in `server/data/` and restart.

## Project layout

```
server/
  data/indices.json    indices: name, currency, holiday calendar, typical level, volatility
  data/fx.json         FX pairs: typical rate, volatility
  data/calendars.json  exchange calendars: time zone, close time, holidays (2025–2027)
  src/server.js        HTTP server and routing
  src/marketData.js    seeded data generator
  src/apiPage.js       API reference page at /api
  test/                tests (node:test)
```
