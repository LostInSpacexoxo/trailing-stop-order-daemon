import { randomUUID } from "node:crypto";
import { check, GuardError, type Config, type ExitOrder } from "./math.js";
import {
  Gate,
  Kucoin,
  Coinbase,
  Hyperliquid,
  Kraken,
  Htx,
  Binance,
  Bybit,
  Okx,
  Bitget,
  network,
} from "./sdk.js";

export const disclosure =
  "Hyperliquid: the SDK attempts referral code SIEBLY and may request 0.1% builder-fee approval from a main wallet.";

export interface Receipt {
  id: string;
  closed?: boolean;
}
export interface Broker {
  submit(order: ExitOrder, asset?: number): Promise<Receipt>;
  cancelOpen(
    id: string,
    asset?: number,
  ): Promise<"closed" | "cancel-requested">;
}

function accepted(ok: unknown): asserts ok {
  check(ok, "SDK did not confirm the requested operation");
}
function receipt(value: unknown, closed = false): Receipt {
  accepted(
    (typeof value === "number" && Number.isSafeInteger(value) && value > 0) ||
      (typeof value === "string" && /^[\w-]{1,128}$/.test(value)),
  );
  return { id: String(value), closed };
}
function numberId(id: string) {
  const n = Number(id);
  accepted(Number.isSafeInteger(n) && n > 0 && String(n) === id);
  return n;
}
const sent = "cancel-requested";
const closed = "closed";
function create(s: Config): Broker {
  const { exchange, symbol } = s;
  function required(key: string) {
    const name = exchange.toUpperCase() + "_" + key;
    const value = process.env[name];
    check(value?.trim(), "Missing " + name);
    return value!;
  }
  function keys() {
    return { apiKey: required("API_KEY"), apiSecret: required("API_SECRET") };
  }
  switch (exchange) {
    case "gateio": {
      const c = new Gate(keys(), network);
      const currency_pair = symbol;
      return {
        async submit({ side, quantity, type, price }) {
          const r = await c.submitSpotOrder({
            currency_pair,
            side,
            type,
            account: "spot",
            amount: quantity,
            ...(price ? { price } : { time_in_force: "ioc" }),
          });
          return receipt(
            r.id,
            r.status === "closed" || r.status === "cancelled",
          );
        },
        async cancelOpen(id) {
          const params = { currency_pair, order_id: id };
          const r = await c.getSpotOrder(params);
          accepted(r.id === id && r.currency_pair === symbol && r.status);
          if (r.status !== "open") return closed;
          accepted((await c.cancelSpotOrder(params)).id === id);
          return sent;
        },
      };
    }
    case "kucoin": {
      const c = new Kucoin(
        { ...keys(), apiPassphrase: required("API_PASSPHRASE") },
        network,
      );
      return {
        async submit({ side, quantity, type, price }) {
          const r = await c.submitHFOrder({
            symbol,
            side,
            type,
            size: quantity,
            clientOid: randomUUID(),
            ...(price ? { price } : {}),
          });
          accepted(r.code === "200000");
          return receipt(r.data.orderId);
        },
        async cancelOpen(orderId) {
          const params = { symbol, orderId };
          const { data: r } = await c.getHFOrderDetailsByOrderId(params);
          accepted(
            r.id === orderId &&
              r.symbol === symbol &&
              typeof r.active === "boolean",
          );
          if (!r.active) return closed;
          accepted((await c.cancelHFOrder(params)).data.orderId === orderId);
          return sent;
        },
      };
    }
    case "coinbase": {
      const c = new Coinbase(keys(), network);
      return {
        async submit({ side, quantity: base_size, price }) {
          const r = await c.submitOrder({
            product_id: symbol,
            side: side === "sell" ? "SELL" : "BUY",
            order_configuration: price
              ? { limit_limit_gtc: { base_size, limit_price: price } }
              : { market_market_ioc: { base_size } },
          });
          accepted(r.success);
          return receipt(r.success_response?.order_id);
        },
        async cancelOpen(order_id) {
          const { order: r } = await c.getOrder({ order_id });
          accepted(
            r.order_id === order_id && r.product_id === symbol && r.status,
          );
          if (r.status !== "OPEN") return closed;
          const [result] = (await c.cancelOrders({ order_ids: [order_id] }))
            .results;
          accepted(result.success && result.order_id === order_id);
          return sent;
        },
      };
    }
    case "hyperliquid": {
      const c = new Hyperliquid(
        {
          privateKey: required("PRIVATE_KEY"),
          accountAddress: process.env.HYPERLIQUID_ACCOUNT_ADDRESS,
        },
        network,
      );
      return {
        async submit({ side, quantity, type, price }, asset) {
          accepted(asset !== undefined && price);
          const r = await c.submitOrder({
            orders: [
              {
                a: asset,
                b: side === "buy",
                p: price,
                s: quantity,
                r: true,
                t: { limit: { tif: type === "market" ? "Ioc" : "Gtc" } },
              },
            ],
          });
          accepted(r.status === "ok");
          const status = r.response.data.statuses[0];
          accepted(status && !("error" in status));
          return "resting" in status
            ? receipt(status.resting.oid)
            : receipt(status.filled.oid, true);
        },
        async cancelOpen(id, asset) {
          const oid = numberId(id);
          const r = await c.getOrderStatus({ oid });
          accepted(
            asset !== undefined &&
              r.status === "order" &&
              r.order.order.oid === oid &&
              r.order.order.coin === symbol &&
              r.order.status,
          );
          if (r.order.status !== "open") return closed;
          const result = await c.cancelOrders({
            cancels: [{ a: asset, o: oid }],
          });
          accepted(
            result.status === "ok" &&
              result.response.data.statuses[0] === "success",
          );
          return sent;
        },
      };
    }
    case "kraken": {
      const c = new Kraken(keys(), network);
      return {
        async submit({ side, quantity, type, price }) {
          const r = await c.submitOrder({
            pair: symbol,
            type: side,
            ordertype: type,
            volume: quantity,
            ...(price ? { price } : {}),
          });
          accepted(!r.error.length);
          return receipt(r.result.txid[0]);
        },
        async cancelOpen(txid) {
          const r = (await c.getOrders({ txid })).result[txid];
          accepted(r.status);
          if (r.status !== "open") return closed;
          accepted((await c.cancelOrder({ txid })).result.count === 1);
          return sent;
        },
      };
    }
    case "htx": {
      const c = new Htx(keys(), network);
      const account = required("ACCOUNT_ID");
      return {
        async submit({ side, quantity, type, price }) {
          const r = await c.submitOrder({
            "account-id": account,
            symbol,
            type: `${side}-${type}`,
            amount: quantity,
            ...(price ? { price } : {}),
          });
          accepted(r.status === "ok");
          return receipt(r.data);
        },
        async cancelOpen(orderId) {
          const { data: r } = await c.getOrder({ orderId });
          accepted(String(r.id) === orderId && r.symbol === symbol && r.state);
          if (!["submitted", "partial-filled"].includes(r.state)) return closed;
          accepted(
            (await c.cancelOrderById({ orderId, symbol })).data === orderId,
          );
          return sent;
        },
      };
    }
    case "binance": {
      const c = new Binance(
        { api_key: required("API_KEY"), api_secret: required("API_SECRET") },
        network,
      );
      return {
        async submit({ side, quantity, price }) {
          const common = {
            symbol,
            side: side === "sell" ? "SELL" : "BUY",
            quantity,
            newOrderRespType: "RESULT",
          } as const;
          const r = price
            ? await c.submitNewOrder({
                ...common,
                type: "LIMIT",
                timeInForce: "GTC",
                price,
              })
            : await c.submitNewOrder({ ...common, type: "MARKET" });
          return receipt(
            r.orderId,
            ["FILLED", "EXPIRED", "CANCELED"].includes(r.status),
          );
        },
        async cancelOpen(id) {
          const params = { symbol, orderId: numberId(id) };
          const r = await c.getOrder(params);
          accepted(String(r.orderId) === id && r.symbol === symbol && r.status);
          if (!["NEW", "PARTIALLY_FILLED"].includes(r.status)) return closed;
          // Binance accepts an optional identifier for the cancel itself.
          const request = {
            ...params,
            newClientOrderId: c.generateNewOrderId(),
          };
          accepted(String((await c.cancelOrder(request)).orderId) === id);
          return sent;
        },
      };
    }
    case "bybit": {
      const c = new Bybit(
        { key: required("API_KEY"), secret: required("API_SECRET") },
        network,
      );
      const pair = { symbol, category: "spot" } as const;
      return {
        async submit({ side, quantity, price }) {
          const r = await c.submitOrder({
            ...pair,
            side: side === "sell" ? "Sell" : "Buy",
            qty: quantity,
            ...(price
              ? { price, orderType: "Limit" }
              : { orderType: "Market", marketUnit: "baseCoin" }),
          });
          accepted(r.retCode === 0);
          return receipt(r.result.orderId);
        },
        async cancelOpen(orderId) {
          const params = { ...pair, orderId };
          const r = await c.getActiveOrders(params);
          accepted(r.retCode === 0);
          if (
            !r.result.list.some(
              (o) =>
                o.symbol === symbol &&
                o.orderId === orderId &&
                ["New", "PartiallyFilled"].includes(o.orderStatus),
            )
          )
            return closed;
          const result = await c.cancelOrder(params);
          accepted(result.retCode === 0 && result.result.orderId === orderId);
          return sent;
        },
      };
    }
    case "okx": {
      const c = new Okx(
        { ...keys(), apiPass: required("API_PASSPHRASE") },
        network,
      );
      const instId = symbol;
      return {
        async submit({ side, quantity, type, price }) {
          const [r] = await c.submitOrder({
            instId,
            tdMode: "cash",
            side,
            ordType: type,
            sz: quantity,
            ...(price ? { px: price } : { tgtCcy: "base_ccy" }),
          });
          accepted(String(r.sCode) === "0");
          return receipt(r.ordId);
        },
        async cancelOpen(ordId) {
          const params = { instId, ordId };
          const [r] = await c.getOrderDetails(params);
          accepted(r.ordId === ordId && r.instId === instId && r.state);
          if (!["live", "partially_filled"].includes(r.state)) return closed;
          const [result] = await c.cancelOrder(params);
          accepted(result.ordId === ordId && result.sCode === "0");
          return sent;
        },
      };
    }
    case "bitget": {
      const c = new Bitget(
        { ...keys(), apiPass: required("API_PASSPHRASE") },
        network,
      );
      return {
        async submit({ side, quantity, type, price }) {
          const r = await c.spotSubmitOrder({
            symbol,
            side,
            orderType: type,
            force: "gtc",
            size: quantity,
            ...(price ? { price } : {}),
          });
          accepted(r.code === "00000");
          return receipt(r.data.orderId);
        },
        async cancelOpen(orderId) {
          const {
            data: [r],
          } = await c.getSpotOrder({ orderId });
          accepted(r.orderId === orderId && r.symbol === symbol && r.status);
          if (!["live", "partially_filled"].includes(r.status)) return closed;
          const result = await c.spotCancelOrder({ symbol, orderId });
          accepted(result.code === "00000" && result.data.orderId === orderId);
          return sent;
        },
      };
    }
  }
}

// Never propagate SDK exceptions, which can include signed request details.
export function broker(s: Config): Broker {
  try {
    return create(s);
  } catch (e) {
    if (e instanceof GuardError) throw e;
    throw new GuardError("Unable to initialize private SDK");
  }
}
