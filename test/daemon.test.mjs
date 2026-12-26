import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import { watch, cancel, status, plan, preview } from "../dist/index.js";
import { credentials, fixture, strategy } from "./fixtures.mjs";

const input = strategy("binance");
const target = { ...input, takeProfit: "100" };
const common = [
  "--exchange",
  "binance",
  "--symbol",
  "BTCUSDT",
  "--quantity",
  "0.5439",
  "--side",
  "long",
  "--trail-pct",
  "5",
];
function cli(f, ...args) {
  return promisify(execFile)(
    process.execPath,
    ["--import", "./test/loopback.mjs", "dist/cli.js", ...args],
    { env: { FIXTURE_PORT: String(f.port) }, timeout: 15000 },
  );
}
test("CLI plan, bounded watch, status and dry cancel", async (t) => {
  const f = await fixture(t);
  const path = ["--state", f.state];
  const { stdout } = await cli(f, "plan", ...common, "--json");
  assert.equal(JSON.parse(stdout).tick.stop, "95");
  const ticks = await cli(
    f,
    "watch",
    ...common,
    ...path,
    "--max-ticks",
    "2",
    "--interval-ms",
    "1",
    "--json",
  );
  const events = ticks.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    events.map((e) => e.event),
    ["tick", "tick"],
  );
  f.price = "94";
  const exit = await cli(
    f,
    "watch",
    ...common,
    ...path,
    "--max-ticks",
    "1",
    "--json",
  );
  const [tick, order] = exit.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(tick.tick.watermark, "100");
  assert.equal(order.entry.status, "simulated");
  assert.equal(order.entry.order.price, "93.82");
  const result = await cli(f, "status", ...path, "--json");
  assert.equal(JSON.parse(result.stdout).tick.trigger, "stop-loss");
  assert.equal(
    JSON.parse((await cli(f, "cancel", ...path, "--json")).stdout).result,
    "no-candidate",
  );
  assert.ok(f.requests.every((r) => !r.operation));
});
test("live trading requires credentials and Hyperliquid disclosure precedes errors", async (t) => {
  const f = await fixture(t, "hyperliquid");
  await assert.rejects(
    cli(
      f,
      "watch",
      "--exchange",
      "hyperliquid",
      "--symbol",
      "BTC",
      "--quantity",
      "1",
      "--side",
      "long",
      "--trail-pct",
      "1",
      "--state",
      f.state,
      "--live",
    ),
    (err) => {
      assert.match(err.stderr, /SIEBLY.*0\.1%.*approval/);
      assert.match(err.stderr, /Missing HYPERLIQUID_PRIVATE_KEY/);
      return true;
    },
  );
  assert.equal(f.requests.length, 0);
});
test(
  "SIGKILL between acceptance and acknowledgment leaves durable intent and releases writer lock",
  { timeout: 15000 },
  async (t) => {
    const f = await fixture(t);
    credentials("binance");
    const pending = new Promise((resolve) => {
      f.hold = resolve;
    });
    const child = spawn(
      process.execPath,
      [
        "--import",
        "./test/loopback.mjs",
        "dist/cli.js",
        "watch",
        ...common,
        "--state",
        f.state,
        "--live",
        "--take-profit",
        "100",
      ],
      {
        env: {
          FIXTURE_PORT: String(f.port),
          BINANCE_API_KEY: process.env.BINANCE_API_KEY,
          BINANCE_API_SECRET: process.env.BINANCE_API_SECRET,
        },
      },
    );
    t.after(() => child.kill("SIGKILL"));
    const exited = once(child, "exit");
    await Promise.race([
      pending,
      exited.then(() => {
        throw Error("Child exited before submission");
      }),
    ]);
    const opts = { state: f.state, maxTicks: 1, live: true };
    await assert.rejects(watch(target, opts), /locked/);
    assert.equal((await status(f.state)).history[0].status, "submitting");
    child.kill("SIGKILL");
    await exited;
    await assert.rejects(watch(target, opts), /Reconcile/);
    assert.equal((await cancel(f.state, true)).result, "no-candidate");
    assert.equal(f.requests.filter((r) => r.operation === "place").length, 1);
  },
);
test("signed errors never propagate credentials or allow a retry", async (t) => {
  const f = await fixture(t);
  credentials("binance");
  f.reject = true;
  const opts = { state: f.state, maxTicks: 1, live: true };
  await assert.rejects(watch(target, opts), (err) => {
    assert.equal(
      err.message,
      "Exit unconfirmed. Reconcile with exchange. Automatic retry blocked.",
    );
    assert.ok(!err.cause);
    return true;
  });
  const text = await readFile(f.state, "utf8");
  for (const value of [
    process.env.BINANCE_API_KEY,
    process.env.BINANCE_API_SECRET,
  ])
    assert.ok(!text.includes(value));
  await assert.rejects(watch(target, opts), /Reconcile/);
  assert.equal(f.requests.filter((r) => r.operation === "place").length, 1);
});
test("closed, simulated, and damaged records never produce cancels", async (t) => {
  const f = await fixture(t);
  credentials("binance");
  const opts = { state: f.state, live: true, maxTicks: 1 };
  await watch(target, opts);
  f.closed = true;
  assert.equal((await cancel(f.state, true)).result, "closed");
  await assert.rejects(watch(target, { ...opts, live: false }), /different/);
  await assert.rejects(watch({ ...target, quantity: "1" }, opts), /different/);
  const saved = await readFile(f.state, "utf8");
  await writeFile(f.state, saved.replace("4321", "9999"));
  await assert.rejects(cancel(f.state, true), /damaged/);
  await writeFile(f.state, "{");
  await assert.rejects(watch(target, opts), /damaged/);
  const simulated = f.state + ".dry";
  await watch(target, { state: simulated });
  assert.equal((await cancel(simulated, true)).result, "no-candidate");
  assert.ok(!f.requests.some((r) => r.operation === "cancel"));
});
test("guards reject invalid strategy, unsupported sources, unsafe sizes and invalid bounds", async (t) => {
  const f = await fixture(t);
  credentials("binance");
  for (const patch of [
    { maxTicks: 0 },
    { intervalMs: -1 },
    { durationSec: 0 },
    { live: "false" },
  ])
    await assert.rejects(watch(input, { state: f.state, ...patch }));
  for (const patch of [
    { maxOrders: 0 },
    { priceSource: "mark" },
    { quantity: "1e2" },
    { trailAmount: "1" },
  ])
    await assert.rejects(plan({ ...input, ...patch }));
  for (const exchange of ["gateio", "bitget", "htx"])
    await assert.rejects(
      plan({ ...strategy(exchange), side: "short", orderType: "market" }),
      /Quote-sized/,
    );
  assert.equal(f.requests.length, 0);
  await assert.rejects(
    watch({ ...target, maxNotionalUsd: "50" }, { live: true, state: f.state }),
    /max notional/,
  );
  assert.ok(!f.requests.some((r) => r.operation));
});
test("short market exit buys rounded base size, stops once on take profit", async (t) => {
  const f = await fixture(t);
  credentials("binance");
  const s = { ...target, side: "short", orderType: "market" };
  const events = [];
  await watch(s, {
    state: f.state,
    live: true,
    onEvent: (e) => events.push(e),
  });
  const order = f.requests.find((r) => r.operation === "place").query;
  assert.equal(order.side, "BUY");
  assert.equal(order.quantity, "0.543");
  assert.equal(order.type, "MARKET");
  assert.equal(order.price, undefined);
  assert.equal(events[0].tick.trigger, "take-profit");
  assert.equal(events[1].entry.status, "submitted");
});
test("abort and duration bounds terminate idle watches", async (t) => {
  const f = await fixture(t);
  const controller = new AbortController();
  const state = await watch(input, {
    state: f.state,
    signal: controller.signal,
    onEvent: () => controller.abort(),
  });
  assert.equal(state.tick.price, "100");
  const start = performance.now();
  await watch(input, { state: f.state, durationSec: 0.1, intervalMs: 60000 });
  assert.ok(performance.now() - start < 2000);
});
test("Hyperliquid market IOC respects significant figures and slippage", () => {
  const s = {
    ...strategy("hyperliquid"),
    orderType: "market",
    quantity: "0.003",
  };
  const rules = {
    tick: "0.001",
    step: "0.001",
    minNotional: "10",
    significantFigures: 5,
  };
  assert.equal(preview(s, "61234", rules).price, "61112");
  assert.equal(preview({ ...s, side: "short" }, "61234", rules).price, "61356");
});
test("inactive human plan projects a stop at activation without arming", async (t) => {
  const f = await fixture(t);
  const { stdout } = await cli(
    f,
    "plan",
    ...common,
    "--activation-price",
    "120",
    "--take-profit",
    "160",
  );
  assert.match(stdout, /watermark=inactive stop=-/);
  assert.match(stdout, /activation=120 initial-stop=114 take-profit=160/);
  assert.match(stdout, /Preview sell 0.543 limit @ 99.8/);
});
test("CLI rejects duplicate options and disallows live plan or external cancel IDs", async (t) => {
  const f = await fixture(t);
  await assert.rejects(cli(f, "plan", ...common, "--quantity", "1"));
  await assert.rejects(cli(f, "plan", ...common, "--live"));
  await assert.rejects(
    cli(f, "cancel", "--state", f.state, "--order-id", "9999", "--live"),
  );
  assert.equal(f.requests.length, 0);
});
test("live smoke script rejects missing opt-in before loading any SDK", async () => {
  await assert.rejects(
    promisify(execFile)(process.execPath, ["scripts/live.mjs"], { env: {} }),
    (e) => e.code === 2,
  );
});
