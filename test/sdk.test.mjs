import test from "node:test";
import assert from "node:assert/strict";
import { fixture, credentials, strategy } from "./fixtures.mjs";
import { exchanges, plan, watch, status, cancel } from "../dist/index.js";

for (const exchange of exchanges)
  test(exchange + " real public and signed SDK on loopback", async (t) => {
    const f = await fixture(t, exchange);
    const input = strategy(exchange);
    const p = await plan(input);
    assert.equal(p.tick.price, "100");
    assert.equal(p.order.quantity, "0.543");
    assert.equal(
      (await plan({ ...input, priceSource: "best-bid-ask" })).tick.price,
      "99",
    );
    assert.equal(
      (await plan({ ...input, side: "short", priceSource: "best-bid-ask" }))
        .tick.price,
      "101",
    );
    if (exchange === "hyperliquid")
      assert.equal(
        (await plan({ ...input, priceSource: "mark" })).tick.price,
        "98",
      );
    credentials(exchange);
    const opts = { state: f.state, maxTicks: 1, live: true };
    await watch(input, opts);
    f.price = "94";
    await watch(input, opts);
    assert.equal((await status(f.state)).history[0].id, "4321");
    const count = f.requests.length;
    await watch(input, opts);
    assert.equal((await cancel(f.state)).result, "would-check-and-cancel");
    assert.equal(f.requests.length, count);
    assert.equal((await cancel(f.state, true)).result, "cancel-requested");
    assert.equal((await cancel(f.state, true)).result, "no-candidate");
    assert.deepEqual(
      f.requests.filter((r) => r.operation).map((r) => r.operation),
      ["place", "lookup", "cancel"],
    );
    const [place, remove] = f.requests.filter((r) =>
      ["place", "cancel"].includes(r.operation),
    );
    const orders = place.body.action?.orders;
    const limit = place.body.order_configuration?.limit_limit_gtc;
    const size =
      orders?.[0].s ??
      limit?.base_size ??
      place.body.amount ??
      place.body.volume ??
      place.body.size ??
      place.body.qty ??
      place.body.sz ??
      place.query.quantity;
    const price =
      orders?.[0].p ??
      limit?.limit_price ??
      place.body.price ??
      place.body.px ??
      place.query.price;
    assert.equal(size, "0.543");
    assert.equal(price, exchange === "hyperliquid" ? "93.812" : "93.82");
    const id =
      remove.body.orderId ??
      remove.body.order_ids?.[0] ??
      remove.body.action?.cancels[0].o ??
      remove.body.txid ??
      remove.body.ordId ??
      remove.query.orderId ??
      remove.path.match(/orders\/(\d+)/)?.[1];
    assert.equal(String(id), "4321");
    for (const { headers: h, body: b, query: q } of [place, remove]) {
      switch (exchange) {
        case "gateio":
          assert.ok(h.sign);
          assert.equal(h["x-gate-channel-id"], "gateapinode");
          break;
        case "kucoin":
          assert.ok(h["kc-api-sign"] && h["kc-api-partner-sign"]);
          assert.equal(h["kc-api-partner"], "NODESDK");
          break;
        case "coinbase":
          assert.ok(h.authorization?.startsWith("Bearer "));
          assert.match(h["user-agent"], /^cbnode\//);
          if (b === place.body) assert.match(b.client_order_id, /^cbnode/);
          else assert.deepEqual(b.order_ids, ["4321"]);
          break;
        case "hyperliquid":
          assert.ok(b.signature?.r && b.signature.s);
          if (b === place.body) {
            assert.equal(orders[0].r, true);
            assert.deepEqual(b.action.builder, {
              b: "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2",
              f: 100,
            });
          } else assert.deepEqual(b.action.cancels, [{ a: 0, o: 4321 }]);
          break;
        case "kraken":
          assert.ok(h["api-sign"]);
          assert.equal(b.broker, "AA56 N84G TOOP ELJQ");
          break;
        case "htx":
          assert.ok(q.Signature);
          assert.equal(b.channel_code, "AA8568bd0c");
          if (b === place.body)
            assert.match(b["client-order-id"], /^AA8568bd0c/);
          break;
        case "binance":
          assert.ok(q.signature);
          assert.match(q.newClientOrderId, /^x-C5MUFJUJ/);
          break;
        case "bybit":
          assert.ok(h["x-bapi-sign"]);
          assert.equal(h["x-referer"], "bybitapinode");
          break;
        case "okx":
          assert.ok(h["ok-access-sign"]);
          assert.equal(b.tag, "159881cb7207BCDE");
          break;
        case "bitget":
          assert.ok(h["access-sign"]);
          assert.equal(h["x-channel-api-code"], "hbnni");
          break;
        default:
          assert.fail("Missing attribution assertions");
      }
    }
    if (exchange === "hyperliquid") {
      const referrals = f.requests.filter(
        (r) => r.body.action?.type === "setReferrer",
      );
      assert.equal(referrals.length, 2);
      for (const { body } of referrals) {
        assert.ok(body.signature?.r);
        assert.equal(body.action.code, "SIEBLY");
      }
    }
  });
