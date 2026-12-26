import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

if (process.env.TRAILING_STOP_LIVE_DATA !== "1") {
  console.error("Set TRAILING_STOP_LIVE_DATA=1 to contact public exchanges.");
  process.exit(2);
}
const dir = mkdtempSync(join(tmpdir(), "trailing-live-"));
const pairs = {
  gateio: "BTC_USDT",
  kucoin: "BTC-USDT",
  coinbase: "BTC-USD",
  hyperliquid: "BTC",
  kraken: "XBTUSD",
  htx: "btcusdt",
  binance: "BTCUSDT",
  bybit: "BTCUSDT",
  okx: "BTC-USDT",
  bitget: "BTCUSDT",
};
try {
  const { exchanges } = await import("../dist/index.js");
  assert.equal(exchanges.length, 10);
  for (const name of exchanges) {
    try {
      const args = [
        "--exchange",
        name,
        "--symbol",
        pairs[name],
        "--quantity",
        "0.001",
        "--side",
        "long",
        "--trail-pct",
        "99",
        "--json",
      ];
      function run(command, ...extra) {
        return execFileSync(
          process.execPath,
          ["dist/cli.js", command, ...args, ...extra],
          { encoding: "utf8", timeout: 45000 },
        )
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
      }
      const [plan] = run("plan");
      assert.ok(
        Number(plan.tick.price) > 0 &&
          Number(plan.order.quantity) > 0 &&
          Number(plan.rules.tick) > 0 &&
          Number(plan.rules.step) > 0,
      );
      const ticks = run(
        "watch",
        "--state",
        join(dir, name + ".json"),
        "--max-ticks",
        "2",
      );
      assert.equal(ticks.length, 2);
      assert.ok(
        ticks.every(
          (t) =>
            t.event === "tick" && t.live === false && Number(t.tick.price) > 0,
        ),
      );
      console.log(name, "plan and two dry ticks passed");
    } catch {
      console.error(name, "failed public plan or bounded watch");
      process.exitCode = 1;
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
