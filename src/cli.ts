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
function print(value: unknown, json: boolean) {
  if (json) console.log(JSON.stringify(value));
  else console.log(JSON.stringify(value, null, 2));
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
  if (command === "status") return print(await status(path), json);
  if (command === "cancel") {
    if (live && (await status(path)).config.exchange === "hyperliquid")
      console.error(disclosure);
    return print(await cancel(path, live), json);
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
  if (command === "plan") return print(await plan(input), json);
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
      if (!json && event.event === "tick") {
        const { price, watermark, stop, trigger } = event.tick;
        console.log(
          `${event.at} ${live ? "live" : "dry-run"} price=${price} watermark=${watermark ?? "inactive"} stop=${stop ?? "-"} trigger=${trigger ?? "-"}`,
        );
      } else print(event, json);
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
