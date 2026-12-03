# Sentinel — Solana Long-Tail Market Intelligence Agent

Sentinel is an autonomous agent that watches the long tail of Solana tokens. It scans CoinGecko onchain data for anomalies, answers questions **only from verified facts** (every number is cited and machine-checked), scores token risk from onchain authorities and liquidity, and publishes a daily digest. Read-only: no custody, no trading, no transactions.

Built for the Superteam Earn **Long Tail: AI Agents with Coingecko Data** hackathon track.

**Live demo:** https://sentinel-solana-agent-a6vljiucw-coepinks.vercel.app — live anomaly feed, grounded Q&A, token risk reports, and the daily digest.

## Screenshots

| Live anomaly feed | Token risk report | Grounded Q&A |
|---|---|---|
| ![Agent feed with live anomaly alerts](https://sentinel-solana-agent.vercel.app/screenshots/feed.png) | ![BONK risk report, score 10/100 LOW](https://sentinel-solana-agent.vercel.app/screenshots/risk.png) | ![Grounded answer with cited facts](https://sentinel-solana-agent.vercel.app/screenshots/ask.png) |

## What it does

1. **Autonomous scans** — pulls trending + new Solana pools from CoinGecko onchain data and runs deterministic anomaly rules (volume-vs-reserve spikes, brand-new pools, big movers, thin liquidity, cross-pool price dislocations). Every feed item carries the numbers that triggered it.
2. **Grounded Q&A** — ask about any Solana token by symbol or mint address. Sentinel gathers facts from CoinGecko + Solana RPC, then answers with citations. An LLM (Groq) may phrase the answer, but **every number in the answer is validated against the fact set**; on any mismatch, a deterministic template answer is used instead. The agent never invents a price.
3. **Token risk reports** — mint/freeze authority status, holder concentration, liquidity depth, pool age, FDV/reserve ratio → a 0–100 risk score with cited findings. Unknown data scores as unknown, never as safe.
4. **Daily digest** — a shareable markdown recap of movers, alerts, and watches, generated from the same scan data so it can be audited against the feed.

## Quick start

```bash
npm install
cp .env.example .env   # optional — everything works without keys
npm run scan           # live anomaly scan (also records data/sample-feed.json)
npm run risk -- DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263   # BONK risk report
npm run ask -- "Is BONK risky?"
npm run digest
npm run dev            # web UI + API on http://localhost:3000
npm test               # offline tests against recorded CoinGecko fixtures
```

## How CoinGecko API is used

CoinGecko onchain data is Sentinel's core market-data source — not a decoration:

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/trending_pools` | Scan universe: prices, reserves, volumes, price changes, pool age |
| `GET /onchain/networks/solana/new_pools` | Fresh-pool detection (<24h) |
| `GET /onchain/networks/solana/tokens/{mint}` | Token price, FDV, total reserve, 24h volume for risk reports |
| `GET /onchain/networks/solana/tokens/{mint}/pools` | Deepest-pool selection, pool age, per-pool dislocation checks |
| `GET /onchain/search/pools` | Fallback token resolution by name/symbol |
| `GET /search` + `GET /coins/{id}` | Authoritative symbol→mint resolution via `platforms.solana` (prevents clone-token confusion) |

Access modes:

- **With `COINGECKO_API_KEY`**: requests go to the CoinGecko Pro API (`pro-api.coingecko.com/api/v3/onchain/...`, `x-cg-pro-api-key` header) — hackathon Analyst keys are Pro keys, so setting the key is enough. `COINGECKO_PLAN=demo` switches to the demo host/header. If a key is ever rejected (401/403), Sentinel falls back to the keyless public API instead of failing.
- **Without a key**: requests go to the public GeckoTerminal API (`api.geckoterminal.com/api/v2`), CoinGecko's public onchain API serving the same data model. (Keyless `api.coingecko.com` onchain endpoints allow trending/new pools but return 401 for token/search endpoints — verified live 2026-12-02 — so the public API is the reliable keyless path. Adding a key upgrades the same code paths transparently.)

Responses are cached in-memory (2 min) and retried with backoff on 429, keeping usage well inside public rate limits.

## How Solana is used

Solana is where Sentinel's risk facts come from — market data says what a token trades at, Solana RPC says what it *is*. Read-only JSON-RPC with multi-endpoint failover (zero runtime dependencies, so the serverless bundle stays lean; `@solana/web3.js` v1 is a devDependency used by the test suite to cross-validate address parsing — web3.js v1's rpc-websockets→uuid@14 chain is ESM-only and crashes CommonJS serverless runtimes, verified live):

- `getParsedAccountInfo` — mint authority, freeze authority, decimals, Token-2022 detection
- `getTokenSupply` — supply for concentration math
- `getTokenLargestAccounts` — top-holder and top-10 concentration (public RPCs rate-limit this method hard; Sentinel retries across endpoints and reports concentration as *unavailable* rather than guessing when every endpoint refuses)

## Architecture

```
src/coingecko.ts  CoinGecko onchain client (key + public modes, cache, retries)
src/solana.ts     Solana RPC client (failover, authority + holder facts)
src/scan.ts       Anomaly rules over trending/new pools -> feed items
src/risk.ts       Deterministic 0-100 risk score with cited findings
src/qa.ts         Grounded Q&A: facts -> LLM phrasing -> number validation -> template fallback
src/digest.ts     Daily digest (markdown + JSON) from scan results
src/handlers.ts   Shared API handlers (local server + Vercel functions)
src/server.ts     Local dev server (Node http, no framework)
src/cli.ts        scan | risk | ask | digest
api/*.ts          Vercel serverless wrappers
public/index.html Dashboard UI (feed, ask box, risk lookup, movers, digest)
tests/            Offline tests on recorded CoinGecko fixtures
```

If live APIs are unreachable, the feed falls back to `data/sample-feed.json` — a real recorded scan, clearly labeled `recorded` in the UI.

## Environment variables

See `.env.example`. All optional:

- `COINGECKO_API_KEY` — upgrade data access to the keyed CoinGecko Pro API (`COINGECKO_PLAN=demo` only for demo keys)
- `GROQ_API_KEY`, `GROQ_MODEL` — enable LLM-phrased answers (validated; template fallback otherwise)
- `SOLANA_RPC_URL` — preferred RPC endpoint (public failover list used otherwise)
- `PORT` — local dev port

## Attribution

Market and onchain data by [CoinGecko](https://www.coingecko.com) (onchain DEX data via GeckoTerminal). Solana RPC reads via public endpoints. Sentinel is market intelligence tooling, not financial advice.

## License

MIT
