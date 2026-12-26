import { createServer } from "node:http";
import { once } from "node:events";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redirect } from "./loopback.mjs";

export const symbols = {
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
export function strategy(exchange) {
  return {
    exchange,
    symbol: symbols[exchange],
    side: "long",
    quantity: "0.5439",
    trailPct: "5",
  };
}
export function credentials(exchange) {
  const name = exchange.toUpperCase();
  process.env[name + "_API_KEY"] = randomBytes(20).toString("hex");
  process.env[name + "_API_SECRET"] =
    exchange === "coinbase"
      ? generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({
          format: "pem",
          type: "sec1",
        })
      : randomBytes(48).toString("base64");
  process.env[name + "_API_PASSPHRASE"] = randomBytes(16).toString("hex");
  process.env.HTX_ACCOUNT_ID = String(randomBytes(3).readUIntBE(0, 3));
  process.env.HYPERLIQUID_PRIVATE_KEY = "0x" + randomBytes(32).toString("hex");
  process.env.HYPERLIQUID_ACCOUNT_ADDRESS =
    "0x" + randomBytes(20).toString("hex");
}

export async function fixture(t, exchange = "binance") {
  const dir = await mkdtemp(join(tmpdir(), "trailing-"));
  const context = {
    requests: [],
    price: "100",
    state: join(dir, "position.json"),
    exchange,
  };
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url, "http://127.0.0.1");
    const body = raw.startsWith("{")
      ? JSON.parse(raw)
      : Object.fromEntries(new URLSearchParams(raw));
    const request = {
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      method: req.method,
      headers: req.headers,
      body,
    };
    context.requests.push(request);
    const response = answer(context, request);
    if (context.hold && request.operation === "place") {
      context.hold();
      return;
    }
    res.setHeader("content-type", "application/json");
    if (!response) {
      res.statusCode = 404;
      console.error(
        "Unhandled fixture",
        req.method,
        url.pathname,
        body.type ?? body.action?.type ?? "",
      );
    }
    if (context.reject && request.operation === "place") res.statusCode = 500;
    res.end(JSON.stringify(response ?? {}));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.port = server.address().port;
  redirect("http://127.0.0.1:" + context.port);
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  return context;
}

function answer(ctx, req) {
  const { path, method, body } = req;
  const { price, exchange } = ctx;
  const symbol = symbols[exchange],
    id = "4321",
    bid = "99",
    ask = "101";
  function op(operation, data) {
    req.operation = operation;
    return data;
  }
  const place = (data) => op("place", data),
    cancel = (data) => op("cancel", data),
    lookup = (data) => op("lookup", data);
  const item = { symbol, orderId: id };
  const ku = (data) => ({ code: "200000", data });
  const ok = (data) => ({ code: "0", msg: "", data: [data] });
  const bg = (data) => ({ code: "00000", data });
  const kr = (result) => ({ error: [], result });
  const by = (result) => ({ retCode: 0, result });
  const htx = (data) => ({ status: "ok", data });
  switch (exchange) {
    case "binance":
      if (path.endsWith("/exchangeInfo"))
        return {
          symbols: [
            {
              symbol,
              quoteAsset: "USDT",
              status: "TRADING",
              filters: [
                { filterType: "PRICE_FILTER", tickSize: "0.01" },
                {
                  filterType: "LOT_SIZE",
                  stepSize: "0.001",
                  minQty: "0.001",
                  maxQty: "500",
                },
                { filterType: "NOTIONAL", minNotional: "5" },
              ],
            },
          ],
        };
      if (path.endsWith("/ticker/24hr"))
        return { symbol, lastPrice: price, bidPrice: bid, askPrice: ask };
      if (path.endsWith("/order")) {
        const order = {
          symbol,
          orderId: Number(id),
          status: ctx.closed ? "FILLED" : "NEW",
        };
        if (method === "POST") return place(order);
        if (method === "GET") return lookup(order);
        if (method === "DELETE") return cancel(order);
      }
      break;
    case "gateio": {
      const order = { currency_pair: symbol, status: "open", id };
      if (path.endsWith("/currency_pairs/" + symbol))
        return {
          id: symbol,
          quote: "USDT",
          precision: 2,
          amount_precision: 3,
          min_quote_amount: "5",
          trade_status: "tradable",
        };
      if (path.endsWith("/tickers"))
        return [
          {
            currency_pair: symbol,
            last: price,
            highest_bid: bid,
            lowest_ask: ask,
          },
        ];
      if (path.endsWith("/spot/orders")) return place(order);
      if (path.endsWith("/orders/" + id))
        return method === "GET" ? lookup(order) : cancel(order);
      break;
    }
    case "kucoin":
      if (path.endsWith("/symbols/" + symbol))
        return ku({
          symbol,
          enableTrading: true,
          quoteCurrency: "USDT",
          baseIncrement: "0.001",
          priceIncrement: "0.01",
          minFunds: "5",
        });
      if (path.endsWith("/level1"))
        return ku({ price, bestBid: bid, bestAsk: ask });
      if (path.endsWith("/hf/orders")) return place(ku(item));
      if (path.endsWith("/hf/orders/" + id))
        return method === "GET"
          ? lookup(ku({ id, symbol, active: true }))
          : cancel(ku(item));
      break;
    case "coinbase": {
      const order = { order_id: id, product_id: symbol, status: "OPEN" };
      if (path.endsWith("/products/" + symbol))
        return {
          ...order,
          product_type: "SPOT",
          quote_currency_id: "USD",
          price_increment: "0.01",
          base_increment: "0.001",
          base_min_size: "0.001",
          quote_min_size: "1",
        };
      if (path.endsWith("/ticker"))
        return { trades: [{ price }], best_bid: bid, best_ask: ask };
      if (path.endsWith("/brokerage/orders"))
        return place({ success: true, success_response: order });
      if (path.endsWith("/historical/" + id)) return lookup({ order });
      if (path.endsWith("/batch_cancel"))
        return cancel({ results: [{ success: true, order_id: id }] });
      break;
    }
    case "hyperliquid": {
      const result = (type, status) => ({
        status: "ok",
        response: { type, data: { statuses: [status] } },
      });
      switch (body.type ?? body.action?.type) {
        case "allPerpMetas":
          return [{ universe: [{ name: symbol, szDecimals: 3 }] }];
        case "spotMeta":
          return { universe: [], tokens: [] };
        case "perpDexs":
          return [null];
        case "metaAndAssetCtxs":
          return [
            { universe: [{ name: symbol, szDecimals: 3 }] },
            [{ markPx: "98" }],
          ];
        case "recentTrades":
          return [
            { px: price, time: 2 },
            { px: "80", time: 1 },
          ];
        case "l2Book":
          return { levels: [[{ px: bid }], [{ px: ask }]] };
        case "maxBuilderFee":
          return 100;
        case "setReferrer":
          return { status: "ok", response: { type: "default" } };
        case "order":
          return place(result("order", { resting: { oid: Number(id) } }));
        case "orderStatus":
          return lookup({
            status: "order",
            order: { status: "open", order: { coin: symbol, oid: Number(id) } },
          });
        case "cancel":
          return cancel(result("cancel", "success"));
      }
      break;
    }
    case "kraken":
      if (path.endsWith("/AssetPairs"))
        return kr({
          XXBTZUSD: {
            altname: symbol,
            status: "online",
            quote: "ZUSD",
            lot_decimals: 3,
            tick_size: "0.01",
            ordermin: "0.001",
            costmin: "2",
          },
        });
      if (path.endsWith("/Ticker"))
        return kr({ XXBTZUSD: { c: [price], b: [bid], a: [ask] } });
      if (path.endsWith("/AddOrder")) return place(kr({ txid: [id] }));
      if (path.endsWith("/QueryOrders"))
        return lookup(kr({ [id]: { status: "open" } }));
      if (path.endsWith("/CancelOrder")) return cancel(kr({ count: 1 }));
      break;
    case "htx":
      if (path.endsWith("/market-symbols"))
        return htx([
          { symbol, qc: "usdt", state: "online", pp: 2, ap: 3, minov: 5 },
        ]);
      if (path.endsWith("/merged"))
        return {
          status: "ok",
          tick: { close: Number(price), bid: [99, 1], ask: [101, 1] },
        };
      if (path.endsWith("/place")) return place(htx(id));
      if (path.endsWith("/orders/" + id))
        return lookup(htx({ id: Number(id), symbol, state: "submitted" }));
      if (path.endsWith("/submitcancel")) return cancel(htx(id));
      break;
    case "bybit":
      if (path.endsWith("/instruments-info"))
        return by({
          list: [
            {
              symbol,
              status: "Trading",
              quoteCoin: "USDT",
              priceFilter: { tickSize: "0.01" },
              lotSizeFilter: { basePrecision: "0.001", minOrderAmt: "5" },
            },
          ],
        });
      if (path.endsWith("/tickers"))
        return by({
          list: [{ symbol, lastPrice: price, bid1Price: bid, ask1Price: ask }],
        });
      if (path.endsWith("/create")) return place(by(item));
      if (path.endsWith("/realtime"))
        return lookup(
          by({
            list: [
              { ...item, orderId: "9999", orderStatus: "New" },
              { ...item, orderStatus: "New" },
            ],
          }),
        );
      if (path.endsWith("/cancel")) return cancel(by(item));
      break;
    case "okx": {
      const order = { ordId: id, instId: symbol, sCode: "0", state: "live" };
      if (path.endsWith("/instruments"))
        return ok({
          instId: symbol,
          quoteCcy: "USDT",
          state: "live",
          tickSz: "0.01",
          lotSz: "0.001",
          minSz: "0.001",
        });
      if (path.endsWith("/ticker"))
        return ok({ instId: symbol, last: price, bidPx: bid, askPx: ask });
      if (path.endsWith("/order"))
        return method === "GET" ? lookup(ok(order)) : place(ok(order));
      if (path.endsWith("/cancel-order")) return cancel(ok(order));
      break;
    }
    case "bitget":
      if (path.endsWith("/symbols"))
        return bg([
          {
            symbol,
            quoteCoin: "USDT",
            status: "online",
            pricePrecision: "2",
            quantityPrecision: "3",
            minTradeUSDT: "5",
          },
        ]);
      if (path.endsWith("/tickers"))
        return bg([{ symbol, lastPr: price, bidPr: bid, askPr: ask }]);
      if (path.endsWith("/place-order")) return place(bg(item));
      if (path.endsWith("/orderInfo"))
        return lookup(bg([{ ...item, status: "live" }]));
      if (path.endsWith("/cancel-order")) return cancel(bg(item));
  }
}
