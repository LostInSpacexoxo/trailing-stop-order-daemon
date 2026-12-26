import test from "node:test";
import assert from "node:assert/strict";
import { advance, preview } from "../dist/math.js";

const base = {
  exchange: "binance",
  symbol: "BTCUSDT",
  side: "long",
  quantity: "0.19999",
  trailPct: "2.5",
};
const rules = { tick: "0.05", step: "0.001", minNotional: "5" };
test("long waits for activation, retains best price and fires at exact stop", () => {
  const s = { ...base, activationPrice: "101.05" };
  let t = advance(s, "100");
  assert.equal(t.watermark, null);
  assert.equal(t.stop, null);
  t = advance(s, "101.05", t);
  assert.equal(t.stop, "98.52375");
  t = advance(s, "102", t);
  t = advance(s, "99.450000000000000001", t);
  assert.equal(t.watermark, "102");
  assert.equal(t.trigger, null);
  assert.equal(advance(s, "99.45", t).trigger, "stop-loss");
});
test("short tracks lows with bps and absolute trail", () => {
  for (const distance of [{ trailBps: "125" }, { trailAmount: "1" }]) {
    const s = {
      ...base,
      trailPct: undefined,
      ...distance,
      side: "short",
      activationPrice: "90",
    };
    let t = advance(s, "91");
    assert.equal(t.stop, null);
    t = advance(s, "90", t);
    t = advance(s, "80", t);
    assert.equal(t.stop, "81");
    assert.equal(advance(s, "81", t).trigger, "stop-loss");
  }
});
test("fixed target operates even before trailing activation", () => {
  assert.equal(
    advance({ ...base, takeProfit: "102", activationPrice: "110" }, "102")
      .trigger,
    "take-profit",
  );
  assert.equal(
    advance({ ...base, side: "short", takeProfit: "80" }, "79").trigger,
    "take-profit",
  );
});
test("limit stays inside slippage and size rounds down", () => {
  const sell = preview({ ...base, slippageBps: "12" }, "100", rules);
  assert.equal(sell.price, "99.9");
  assert.equal(sell.quantity, "0.199");
  assert.equal(sell.notional, "19.8801");
  assert.equal(
    preview({ ...base, side: "short", slippageBps: "12" }, "100", rules).price,
    "100.1",
  );
  assert.equal(
    preview({ ...base, orderType: "market" }, "100", rules).price,
    undefined,
  );
});
test("caps, venue minimums and unsafe inputs fail closed", () => {
  for (const patch of [
    { quantity: "0.0009" },
    { quantity: "0.05" },
    { maxNotionalUsd: "19.89" },
    { side: "short", maxNotionalUsd: "19.91" },
    { trailAmount: "1" },
    { trailPct: "100" },
    { quantity: "NaN" },
    { slippageBps: "10000" },
  ])
    assert.throws(() => preview({ ...base, ...patch }, "100", rules));
  assert.throws(() => preview(base, "100", { ...rules, minQuantity: "0.2" }));
  assert.throws(() => advance(base, "0"));
});
