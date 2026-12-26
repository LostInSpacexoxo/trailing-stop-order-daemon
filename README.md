# trailing-stop-order-daemon

Watch one long or short position from Node.js 20+ and prepare a trailing stop-loss or fixed take-profit exit. Public price checks need no keys. **Orders and cancellations are dry-run by default.**

> **Hyperliquid referral and builder fees**
>
> On live orders and cancellations the SDK attempts to set referral code **SIEBLY**. It checks for builder approval on orders and can request **0.1% builder-fee approval** in the background when given a main-wallet key. Approved orders can include the builder fee. An agent wallet cannot grant approval. Review the [SDK disclosure](https://github.com/sieblyio/hyperliquid-api#referral--builder-codes-4-fee-discount) before enabling live mode.

The daemon uses the Siebly SDKs because they make request signing, reconnects and TypeScript types easy to use. It polls REST market data and preserves the SDKs’ broker, referral and channel defaults. No telemetry or postinstall scripts.

## Install

Use a current Node 20 or newer release. Run directly with npx or install the package in your project.

```sh
npx trailing-stop-order-daemon@0.1.0 --help
npm install trailing-stop-order-daemon@0.1.0
```

To install from GitHub with npm, allow the TypeScript prepare step.

```sh
npm install github:LostInSpacexoxo/trailing-stop-order-daemon
npx trailing-stop-order-daemon --help
```

## Plan and simulate

Use the exchange’s native symbol and a quantity in base units. This example watches 0.001 BTC on Binance.

```sh
npx trailing-stop-order-daemon plan --exchange binance --symbol BTCUSDT \
  --side long --quantity 0.001 --trail-pct 3 --max-notional-usd 250

npx trailing-stop-order-daemon watch --exchange binance --symbol BTCUSDT \
  --side long --quantity 0.001 --trail-pct 3 --max-notional-usd 250 \
  --state btc.state.json --max-ticks 2 --json

npx trailing-stop-order-daemon status --state btc.state.json
npx trailing-stop-order-daemon cancel --state btc.state.json
```

- `plan` fetches public prices and trading rules. It shows a hypothetical exit at the sampled price. Before activation, the initial stop assumes a first active tick exactly at the activation threshold.
- `watch` polls every 2 seconds after each sample. Use `--interval-ms` to change the delay. Stop at the first exit, `--max-ticks N`, `--duration-sec N` or an interrupt. Omit both bounds to keep watching. A pending request can take time to finish.
- `status` reads the last saved tick, watermark, stop and order history locally.
- `cancel` previews a recorded candidate locally. With `--live` it asks the SDK whether that specific ID is still open before requesting cancellation. A cancel acknowledgment can race a fill. Check the venue for final execution.
- Add `--json` for JSON output or newline-delimited events from `watch`. Diagnostics and live Hyperliquid disclosures go to stderr.

### Strategy

Choose exactly one distance. For a 2% trail use `--trail-pct 2` or `--trail-bps 200`. Use `--trail-amount 50` for 50 quote units. Enter plain positive decimals without exponents. Relative trails must be below 100%.

| Option               | Behavior                                                                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `--side long`        | Track the highest active price. Sell at or below the high minus the trail.                                                                    |
| `--side short`       | Track the lowest active price. Buy at or above the low plus the trail.                                                                        |
| `--activation-price` | Arm at or above this price for longs, at or below it for shorts. Once active, stay active.                                                    |
| `--take-profit`      | Exit at or above this fixed price for longs, at or below it for shorts. Works even before trailing activation.                                |
| `--price-source`     | Default `last`. Use `bid`, `ask`, or `best-bid-ask` for the exit side (long bid, short ask). Only Hyperliquid perpetuals support `mark`.      |
| `--order-type`       | Default `limit` with a protective price. `market` uses a base-sized market order where supported.                                             |
| `--slippage-bps`     | Default 20, from 0 to below 10000. Sell limits round up and buy limits round down to keep the price inside the allowance.                     |
| `--max-notional-usd` | Default 1000. Check rounded quantity times the higher of the reference and limit price before submitting. USD, USDC and USDT count at parity. |
| `--max-orders`       | Positive integer, default 1. Each state ends after one exit even with a higher ceiling.                                                       |

Quantity rounds down to the lot step. The daemon checks the venue minimums before placing the order. Market prices can move after sampling, so the submission cap cannot guarantee final fill value. A market order has no limit-price protection. A protective limit can remain open, partially fill or miss a fast market.

### Actual CLI output on loopback

The following run used the real Binance SDK with a local fixture, a quantity of 0.5439 and a 5% trail. The first four lines are from `plan`. Two one-tick dry watches shared a state file. The second sample fell through the saved stop.

```text
binance BTCUSDT long last price=100 watermark=100 stop=95 trigger=-
activation=immediate initial-stop=95 take-profit=-
tick=0.01 step=0.001 min-notional=5 min-quantity=0.001
Preview sell 0.543 limit @ 99.8 notional=54.1914
2026-12-26T05:07:59.361Z dry-run price=100 watermark=100 stop=95 trigger=-
2026-12-26T05:07:59.780Z dry-run price=94 watermark=100 stop=95 trigger=stop-loss
exit simulated - sell 0.543 limit @ 93.82 notional=50.94426
```

## Live execution and recovery

**This is a client-side watcher.** No exchange stop is installed. Prices between samples can be missed. Network, data, validation or filesystem failures can stop the process. Monitor the exit code and the venue. Run one watcher per position on a trusted local filesystem supporting advisory locks and atomic rename.

For live execution, supply the environment variables below through a secure runtime and explicitly add `--live` to `watch`. Use a separate state path from simulations. The CLI accepts no key flags. Only grant the necessary order and order-status permissions. Keep the same account on restart and cancellation.

For all spot venues replace `PREFIX` in `PREFIX_API_KEY` and `PREFIX_API_SECRET` with the uppercase exchange name. For Coinbase Advanced Trade these are the CDP key name and signing key. Kraken expects a base64 secret. Hyperliquid uses the wallet variables in the table instead.

| Exchange    | Example  | Additional settings                                                                                      | SDK                                                                                                                  |
| ----------- | -------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| gateio      | BTC_USDT | —                                                                                                        | [npm](https://www.npmjs.com/package/gateio-api) · [GitHub](https://github.com/sieblyio/gateio-api)                   |
| kucoin      | BTC-USDT | `KUCOIN_API_PASSPHRASE`                                                                                  | [npm](https://www.npmjs.com/package/kucoin-api) · [GitHub](https://github.com/sieblyio/kucoin-api)                   |
| coinbase    | BTC-USD  | —                                                                                                        | [npm](https://www.npmjs.com/package/coinbase-api) · [GitHub](https://github.com/sieblyio/coinbase-api)               |
| hyperliquid | BTC      | `HYPERLIQUID_PRIVATE_KEY`, optional `HYPERLIQUID_ACCOUNT_ADDRESS` for the account behind an agent wallet | [npm](https://www.npmjs.com/package/@siebly/hyperliquid-api) · [GitHub](https://github.com/sieblyio/hyperliquid-api) |
| kraken      | XBTUSD   | —                                                                                                        | [npm](https://www.npmjs.com/package/@siebly/kraken-api) · [GitHub](https://github.com/sieblyio/kraken-api)           |
| htx         | btcusdt  | `HTX_ACCOUNT_ID`                                                                                         | [npm](https://www.npmjs.com/package/@siebly/htx-api) · [GitHub](https://github.com/sieblyio/htx-api)                 |
| binance     | BTCUSDT  | —                                                                                                        | [npm](https://www.npmjs.com/package/binance) · [GitHub](https://github.com/sieblyio/binance)                         |
| bybit       | BTCUSDT  | —                                                                                                        | [npm](https://www.npmjs.com/package/bybit-api) · [GitHub](https://github.com/sieblyio/bybit-api)                     |
| okx         | BTC-USDT | `OKX_API_PASSPHRASE`                                                                                     | [npm](https://www.npmjs.com/package/okx-api) · [GitHub](https://github.com/sieblyio/okx-api)                         |
| bitget      | BTCUSDT  | `BITGET_API_PASSPHRASE`                                                                                  | [npm](https://www.npmjs.com/package/bitget-api) · [GitHub](https://github.com/sieblyio/bitget-api)                   |

Spot exits are cash buys or sells. Verify holdings and position size yourself. A short-side buy does not borrow, repay margin debt or close a derivatives contract. Gate.io, HTX and Bitget require a limit for short exits because their market buys use quote amounts. OKX publishes a minimum base size for spot. Where no separate quote minimum is available, only the published size minimum applies. Hyperliquid uses native perpetuals, reduce-only orders, [five-significant-figure price rules](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size), the [10 USD minimum](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/error-responses) and an immediate-or-cancel limit for market exits.

### State guarantees

- Keep the JSON snapshot and its sibling `.lock` file in a private directory. Each checkpoint syncs a temporary file before atomic replacement. The OS releases the writer lock on process death. The checksum detects accidental damage. Only trust files you control.
- Resume with the same strategy, execution mode and path. Polling bounds may change. The daemon never submits another exit for a triggered state, including after cancellation.
- A live order is recorded as `submitting` before the SDK call. If interrupted or the response is ambiguous, the daemon refuses to retry. Check orders and fills on the venue before starting another position. A missing acknowledgment can mean either zero or one accepted order.
- A `submitted` entry contains the returned ID. Only these entries are candidates for live cancellation. `cancel-requested` records the acknowledgment. Dry-run exits have no exchange ID. Never delete or roll back state to retry a trade.

## ESM library

```js
import { plan, watch, status, cancel } from "trailing-stop-order-daemon";

const strategy = {
  exchange: "kraken",
  symbol: "XBTUSD",
  side: "long",
  quantity: "0.001",
  trailBps: "150",
  priceSource: "best-bid-ask",
};

const state = "kraken.state.json";
console.log(await plan(strategy));
await watch(strategy, { state, maxTicks: 2, onEvent: console.log });
console.log(await status(state));
console.log(await cancel(state));
```

The library also exports `configure`, `advance`, `preview`, `exchanges`, `disclosure` and TypeScript declarations. Pass an AbortSignal in `watch` options for graceful shutdown. The explicit live switches are `watch(strategy, { state, live: true })` and `cancel(state, true)`.

## Development

```sh
npm ci
npm run typecheck
npm run build
npm run lint
npm test
npm run verify:package
```

Offline tests route the actual SDK transports to local HTTP fixtures, generate ephemeral signing material and exercise crash recovery. The package check installs a temporary tarball with scripts disabled.

The separate public-data check requires an explicit opt-in. It runs a keyless plan and two dry ticks per exchange. It reports each venue’s result and fails if any venue fails. Without the opt-in it exits 2.

```sh
TRAILING_STOP_LIVE_DATA=1 npm run test:live
```

[MIT license](LICENSE)
