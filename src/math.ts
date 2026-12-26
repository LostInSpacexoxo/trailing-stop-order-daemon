import { Decimal } from "decimal.js";
import { z } from "zod";

export class GuardError extends Error {}
export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new GuardError(message);
}
export const exchanges = [
  "gateio",
  "kucoin",
  "coinbase",
  "hyperliquid",
  "kraken",
  "htx",
  "binance",
  "bybit",
  "okx",
  "bitget",
] as const;
export type Exchange = (typeof exchanges)[number];
const D = Decimal.clone({ precision: 100 });
const decimal = z.string().regex(/^\d{1,20}(\.\d{1,24})?$/);
const positive = decimal.refine((v) => Number(v) > 0);
const strategy = z.strictObject({
  exchange: z.enum(exchanges),
  symbol: z
    .string()
    .regex(/^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)?$/)
    .max(48),
  side: z.enum(["long", "short"]),
  quantity: positive,
  trailPct: positive.refine((v) => Number(v) < 100).optional(),
  trailBps: positive.refine((v) => Number(v) < 10000).optional(),
  trailAmount: positive.optional(),
  activationPrice: positive.optional(),
  takeProfit: positive.optional(),
  priceSource: z
    .enum(["last", "mark", "bid", "ask", "best-bid-ask"])
    .default("last"),
  orderType: z.enum(["limit", "market"]).default("limit"),
  slippageBps: decimal.refine((v) => Number(v) < 10000).default("20"),
  maxNotionalUsd: positive.default("1000"),
  maxOrders: z.number().int().positive().default(1),
});
export type Strategy = z.input<typeof strategy>;
export type Config = z.output<typeof strategy>;

export function configure(input: Strategy): Config {
  const parsed = strategy.safeParse(input);
  if (!parsed.success)
    throw new GuardError(
      "Invalid strategy field: " + parsed.error.issues[0].path.join("."),
    );
  const s = parsed.data;
  check(
    [s.trailPct, s.trailBps, s.trailAmount].filter(Boolean).length === 1,
    "Specify exactly one trailing distance",
  );
  check(
    s.exchange === "hyperliquid" || s.priceSource !== "mark",
    "Mark price requires Hyperliquid perpetuals",
  );
  check(
    s.side !== "short" ||
      s.orderType !== "market" ||
      !["htx", "gateio", "bitget"].includes(s.exchange),
    "Quote-sized market buy unsupported here. Use a protective limit.",
  );
  return s;
}

export interface Tick {
  price: string;
  watermark: string | null;
  stop: string | null;
  trigger: "take-profit" | "stop-loss" | null;
}

function amount(v: string) {
  check(positive.safeParse(v).success, "Expected a positive decimal");
  return new D(v);
}

export function advance(input: Strategy, price: string, previous?: Tick): Tick {
  const s = configure(input);
  const p = amount(price);
  const long = s.side === "long";
  const reached = (target: string) => (long ? p.gte(target) : p.lte(target));
  let watermark = previous?.watermark ?? null;
  let stop = null;
  let breached = false;
  if (watermark || !s.activationPrice || reached(s.activationPrice)) {
    const prior = amount(watermark ?? price);
    const best = long ? D.max(p, prior) : D.min(p, prior);
    watermark = best.toFixed();
    const distance = s.trailAmount
      ? amount(s.trailAmount)
      : best.times(s.trailBps ?? s.trailPct!).div(s.trailBps ? 10000 : 100);
    const level = long ? best.minus(distance) : best.plus(distance);
    check(level.gt(0), "Trailing amount would give a nonpositive stop");
    stop = level.toFixed();
    breached = long ? p.lte(level) : p.gte(level);
  }
  const profit = s.takeProfit && reached(s.takeProfit);
  return {
    price,
    watermark,
    stop,
    trigger: profit ? "take-profit" : breached ? "stop-loss" : null,
  };
}

export interface Rules {
  tick: string;
  step: string;
  minNotional: string;
  minQuantity?: string;
  maxQuantity?: string;
  // Hyperliquid perpetuals have a second, significant-figure constraint.
  significantFigures?: number;
  asset?: number;
}
export interface ExitOrder {
  side: "buy" | "sell";
  type: "limit" | "market";
  quantity: string;
  price?: string;
  notional: string;
}
export function preview(
  input: Strategy,
  price: string,
  rules: Rules,
): ExitOrder {
  const s = configure(input);
  const reference = amount(price);
  const sell = s.side === "long";
  const step = amount(rules.step);
  const size = amount(s.quantity).divToInt(step).times(step);
  check(
    size.gt(0) &&
      size.gte(rules.minQuantity ?? 0) &&
      (!rules.maxQuantity || size.lte(rules.maxQuantity)),
    "Quantity outside venue limits",
  );
  let tick = amount(rules.tick);
  let value = reference;
  // Hyperliquid represents market orders as aggressive IOC limits.
  const priced = s.orderType === "limit" || s.exchange === "hyperliquid";
  if (priced) {
    const slip = reference.times(s.slippageBps).div(10000);
    const raw = sell ? reference.minus(slip) : reference.plus(slip);
    if (rules.significantFigures) {
      tick = D.max(
        tick,
        D.min(1, new D(10).pow(raw.e + 1 - rules.significantFigures)),
      );
    }
    const units = raw.div(tick);
    value = (sell ? units.ceil() : units.floor()).times(tick);
  }
  check(
    value.gt(0) &&
      decimal.safeParse(rules.minNotional).success &&
      size.times(value).gte(rules.minNotional),
    "Below venue minimum notional or invalid price",
  );
  check(
    size.times(D.max(reference, value)).lte(s.maxNotionalUsd),
    "Exit exceeds max notional",
  );
  return {
    side: sell ? "sell" : "buy",
    type: s.orderType,
    quantity: size.toFixed(),
    ...(priced ? { price: value.toFixed() } : {}),
    notional: size.times(value).toFixed(),
  };
}
