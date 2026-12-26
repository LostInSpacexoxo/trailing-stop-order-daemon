#!/usr/bin/env node
import { parseArgs } from "node:util";
import {
  cancel,
  disclosure,
  exchanges,
  GuardError,
  plan,
  status,
  watch,
  type Strategy,
  type Tick,
  type ExitOrder,
} from "./index.js";
import { check } from "./math.js";

const help = `trailing-stop-order-daemon 0.1.0

  plan   --exchange NAME --symbol PAIR --side long|short --quantity SIZE [strategy]
  watch  (same options as plan) --state FILE [--max-ticks N] [--duration-sec N]
         [--interval-ms 2000] [--live]
  status --state FILE
  cancel --state FILE [--live]

Choose exactly one of --trail-pct P, --trail-bps B or --trail-amount A.
  --activation-price P   --take-profit P
  --price-source last|mark|bid|ask|best-bid-ask
  --order-type limit|market   --slippage-bps 20
  --max-notional-usd 1000     --max-orders 1
  --json  Emit JSON, one event per line for watch

Exchanges: ${exchanges.join(", ")}
Dry-run by default. Only --live with exchange credentials enables trading.
${disclosure}`;

const fields = [
  "exchange",
  "symbol",
  "side",
  "quantity",
  "trail-pct",
  "trail-bps",
  "trail-amount",
  "activation-price",
  "take-profit",
  "price-source",
  "order-type",
  "slippage-bps",
  "max-notional-usd",
  "max-orders",
];
const timing = ["max-ticks", "duration-sec", "interval-ms"];
function tickText({ price, watermark, stop, trigger }: Tick) {
  return `price=${price} watermark=${watermark ?? "inactive"} stop=${stop ?? "-"} trigger=${trigger ?? "-"}`;
}
function orderText({ side, type, quantity, price, notional }: ExitOrder) {
  return `${side} ${quantity} ${type}${price ? " @ " + price : ""} notional=${notional}`;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help" || args.includes("--help"))
    return console.log(help);
  check(
    ["plan", "watch", "cancel", "status"].includes(command),
    "Expected plan, watch, status or cancel. See --help.",
  );
  const strings = [
    ...(command === "watch" || command === "plan" ? fields : []),
    ...(command === "watch" ? timing : []),
    ...(command === "plan" ? [] : ["state"]),
  ];
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      ...Object.fromEntries(strings.map((name) => [name, { type: "string" }])),
      json: { type: "boolean" },
      ...(command === "watch" || command === "cancel"
        ? { live: { type: "boolean" as const } }
        : {}),
    },
  });
  check(
    Object.keys(values).length === tokens.length,
    "Duplicate or unexpected option",
  );
  const v = values as Record<string, string | boolean | undefined>;
  const json = v.json === true,
    live = v.live === true;
  const path = v.state as string;
  check(command === "plan" || path, "Specify --state");
  if (command === "status") {
    const state = await status(path);
    if (json) return console.log(JSON.stringify(state));
    const { config, tick, history, updatedAt } = state;
    console.log(
      `${config.exchange} ${config.symbol} ${config.side} ${state.live ? "live" : "dry-run"} ${updatedAt}`,
    );
    console.log(tickText(tick));
    if (!history.length) console.log("No exits recorded");
    for (const e of history)
      console.log(e.at, e.status, e.id ?? "-", orderText(e.order));
    return;
  }
  if (command === "cancel") {
    if (live && (await status(path)).config.exchange === "hyperliquid")
      console.error(disclosure);
    const outcome = await cancel(path, live);
    return console.log(
      json
        ? JSON.stringify(outcome)
        : [outcome.result, outcome.id].filter(Boolean).join(" "),
    );
  }
  if (live && v.exchange === "hyperliquid") console.error(disclosure);
  const number = (field: string) =>
    v[field] === undefined ? undefined : Number(v[field]);
  const input = Object.fromEntries(
    fields
      .filter((key) => v[key] !== undefined)
      .map((key) => [
        key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()),
        key === "max-orders" ? number(key) : v[key],
      ]),
  ) as Strategy;
  if (command === "plan") {
    const result = await plan(input);
    if (json) return console.log(JSON.stringify(result));
    const { config: c, rules: r, order, tick, initialStop } = result;
    console.log(
      `${c.exchange} ${c.symbol} ${c.side} ${c.priceSource} ${tickText(tick)}`,
    );
    console.log(
      `activation=${c.activationPrice ?? "immediate"} initial-stop=${initialStop} take-profit=${c.takeProfit ?? "-"}`,
    );
    console.log(
      `tick=${r.tick} step=${r.step} min-notional=${r.minNotional} min-quantity=${r.minQuantity ?? "-"}`,
    );
    return console.log("Preview", orderText(order));
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  await watch(input, {
    state: path,
    live,
    maxTicks: number("max-ticks"),
    durationSec: number("duration-sec"),
    intervalMs: number("interval-ms"),
    signal: controller.signal,
    onEvent: (event) => {
      if (json) return console.log(JSON.stringify(event));
      if (event.event === "tick")
        return console.log(
          event.at,
          live ? "live" : "dry-run",
          tickText(event.tick),
        );
      const { status, id, order } = event.entry;
      console.log(event.event, status, id ?? "-", orderText(order));
    },
  });
}
main().catch((error) => {
  console.error(
    error instanceof GuardError
      ? error.message
      : "Command failed. Check options, state path and permissions. See --help.",
  );
  process.exitCode = 1;
});
