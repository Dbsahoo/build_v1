# AlgoTradeBOT

Swing and intraday decision-support dashboard for NSE stocks, with paper trading. Node.js 18+ only.
This folder is self-contained: code, settings, keys and all cached data live inside it. Copy the whole folder to move it.

```
node/
  start.sh         start the dashboard -> http://127.0.0.1:8787   (PORT=8788 ./start.sh for another port)
  paper.sh         paper trading from the command line
  config.env       keys and settings (Kite key/token, login, flags): edit this file
  data/            everything the app saves (see below)
  fixtures/        demo data for --demo mode (synthetic, not real prices)
  src/ web/ test/  code, pages, tests
  report.json / intraday.json / backtest.json   latest scan and backtest results
```

## Run
```bash
./start.sh                 # first run does npm install
./paper.sh status          # paper trading status
./paper.sh run             # paper trading without the dashboard
npm test                   # tests
```

## Where things are stored
- `config.env`: keys and settings. Never commit or share it once it holds real keys.
- `data/paper.json`: the paper-trading book (intraday and swing). Back it up if you want to keep the record.
- `data/settings.json`: capital and risk (created when you save Settings; default ₹50,000 and 1%).
- `data/connectors.json`, `data/mcp_auth/`: chosen data sources and the Kite MCP login (log in again from Data Sources on a new copy; the login is not copied).
- `data/candles/`, `data/yahoo/`, `data/kite_intraday/`, `data/tokens.json`: price caches. Safe to delete; they refill on the next scan (Kite intraday history needs a Kite login).
- Set `ALGOTRADEBOT_DATA=/some/folder` to keep the data somewhere else.

Only one copy should run paper trading against the same `data/` folder at a time.

## Login
The dashboard asks for a sign-in first. Default: user `admin`, password `admin1234$`.
Override with `DASH_USER` / `DASH_PASS` in `config.env`. Five wrong attempts lock that address out for 15 minutes; sessions last 12 hours and end when the server restarts.
Change the default before exposing this anywhere, and serve it over https only (`COOKIE_SECURE=1`, `ALLOWED_HOSTS=your.domain`, `BIND_HOST=0.0.0.0`).

## Public hosting
The dashboard listens on 127.0.0.1 only unless you set `BIND_HOST`, and it rejects any host name not in `ALLOWED_HOSTS`.
Paper trading never places orders; the dashboard never places orders.
Decision-support only, not investment advice.
