import { Decimal } from "decimal.js";
import { check, GuardError, type Config, type Rules } from "./math.js";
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

function unit(places: unknown) {
  const n = Number(places);
  check(
    places != null && places !== "" && Number.isInteger(n) && n >= 0 && n <= 24,
    "Missing or invalid venue precision",
  );
  return new Decimal(10).pow(-n).toFixed();
}

export interface Market {
  price: string;
  rules: Rules;
}

export async function market(s: Config): Promise<Market> {
  const { symbol, exchange } = s;
  const source =
    s.priceSource === "best-bid-ask"
      ? s.side === "long"
        ? "bid"
        : "ask"
      : s.priceSource;
  function snapshot(
    quote: unknown,
    rules: Rules,
    last: unknown,
    bid?: unknown,
    ask?: unknown,
    mark?: unknown,
  ): Market {
    check(
      ["USD", "USDT", "USDC", "ZUSD"].includes(String(quote).toUpperCase()),
      "Requires a USD, USDC or USDT quote",
    );
    const value = { last, bid, ask, mark }[source];
    check(
      typeof value === "string" || typeof value === "number",
      "Price unavailable",
    );
    return { price: new Decimal(value).toFixed(), rules };
  }
  try {
    switch (exchange) {
      case "gateio": {
        const c = new Gate({}, network);
        const pair = { currency_pair: symbol };
        const [r, [t]] = await Promise.all([
          c.getSpotCurrencyPair(pair),
          c.getSpotTicker(pair),
        ]);
        check(
          r.id === symbol &&
            t.currency_pair === symbol &&
            r.trade_status === "tradable",
          "Gate pair unavailable",
        );
        return snapshot(
          r.quote,
          {
            tick: unit(r.precision),
            step: unit(r.amount_precision),
            minQuantity: r.min_base_amount,
            minNotional: r.min_quote_amount!,
          },
          t.last,
          t.highest_bid,
          t.lowest_ask,
        );
      }
      case "kucoin": {
        const c = new Kucoin({}, network);
        const [{ data: r }, { data: t }] = await Promise.all([
          c.getSymbol({ symbol }),
          c.getTicker({ symbol }),
        ]);
        check(
          r.symbol === symbol && r.enableTrading,
          "KuCoin pair unavailable",
        );
        return snapshot(
          r.quoteCurrency,
          {
            tick: r.priceIncrement,
            step: r.baseIncrement,
            minQuantity: r.baseMinSize,
            minNotional: r.minFunds,
          },
          t.price,
          t.bestBid,
          t.bestAsk,
        );
      }
      case "coinbase": {
        const c = new Coinbase({}, network);
        const product_id = symbol;
        const [r, t] = await Promise.all([
          c.getPublicProduct({ product_id }),
          c.getPublicMarketTrades({ product_id, limit: 1 }),
        ]);
        check(
          r.product_id === symbol &&
            r.product_type === "SPOT" &&
            !r.trading_disabled &&
            !r.cancel_only &&
            !r.is_disabled,
          "Coinbase pair unavailable",
        );
        return snapshot(
          r.quote_currency_id,
          {
            tick: r.price_increment || r.quote_increment,
            step: r.base_increment,
            minQuantity: r.base_min_size,
            minNotional: r.quote_min_size,
          },
          t.trades[0]?.price,
          t.best_bid,
          t.best_ask,
        );
      }
      case "hyperliquid": {
        const c = new Hyperliquid({}, network);
        const coin = symbol;
        const [[meta, contexts], trades, book] = await Promise.all([
          c.getPerpAssetContexts(),
          source === "last" ? c.getRecentTrades({ coin }) : undefined,
          source === "bid" || source === "ask"
            ? c.getOrderBook({ coin })
            : undefined,
        ]);
        const asset = meta.universe.findIndex((row) => row.name === coin);
        const r = meta.universe[asset];
        check(r && !r.isDelisted, "Unknown perpetual");
        const latest = trades?.reduce((a, b) => (a.time > b.time ? a : b));
        return snapshot(
          "USDC",
          {
            asset,
            tick: unit(6 - r.szDecimals),
            step: unit(r.szDecimals),
            significantFigures: 5,
            minNotional: "10",
          },
          latest?.px,
          book?.levels[0][0]?.px,
          book?.levels[1][0]?.px,
          contexts[asset].markPx,
        );
      }
      case "kraken": {
        const c = new Kraken({}, network);
        const pair = symbol;
        const [pairs, ticker] = await Promise.all([
          c.getAssetPairs({ pair }),
          c.getTicker({ pair }),
        ]);
        const [key, r] = Object.entries(pairs.result)[0];
        const t = ticker.result[key];
        check(
          (r.altname === symbol || key === symbol) && r.status === "online",
          "Kraken pair unavailable",
        );
        return snapshot(
          r.quote,
          {
            tick: r.tick_size || unit(r.pair_decimals),
            step: unit(r.lot_decimals),
            minQuantity: r.ordermin,
            minNotional: r.costmin ?? "0",
          },
          t.c[0],
          t.b[0],
          t.a[0],
        );
      }
      case "htx": {
        const c = new Htx({}, network);
        const [{ data }, { tick: t }] = await Promise.all([
          c.getMarketSymbolsSettings({ symbols: symbol }),
          c.getTicker({ symbol }),
        ]);
        const r = data.find((row) => row.symbol === symbol);
        check(r && r.state === "online", "HTX pair unavailable");
        return snapshot(
          r.qc,
          { tick: unit(r.pp), step: unit(r.ap), minNotional: String(r.minov) },
          t.close,
          t.bid[0],
          t.ask[0],
        );
      }
      case "binance": {
        const c = new Binance({ disableTimeSync: true }, network);
        const [info, t] = await Promise.all([
          c.getExchangeInfo({ symbol }),
          c.get24hrChangeStatistics({ symbol }),
        ]);
        const r = info.symbols.find((row) => row.symbol === symbol);
        check(
          r?.status === "TRADING" && t.symbol === symbol && "bidPrice" in t,
          "Binance pair unavailable",
        );
        const price = r.filters.find((f) => f.filterType === "PRICE_FILTER")!;
        const lot = r.filters.find((f) => f.filterType === "LOT_SIZE")!;
        const marketLot =
          s.orderType === "market"
            ? r.filters.find((f) => f.filterType === "MARKET_LOT_SIZE")
            : undefined;
        const min = r.filters.find(
          (f) => f.filterType === "NOTIONAL" || f.filterType === "MIN_NOTIONAL",
        )!;
        return snapshot(
          r.quoteAsset,
          {
            tick: String(price.tickSize),
            step: String(
              marketLot && Number(marketLot.stepSize)
                ? marketLot.stepSize
                : lot.stepSize,
            ),
            minQuantity: String(
              Decimal.max(lot.minQty, marketLot?.minQty ?? 0),
            ),
            maxQuantity: String(marketLot?.maxQty ?? lot.maxQty),
            minNotional: String(min.minNotional),
          },
          t.lastPrice,
          t.bidPrice,
          t.askPrice,
        );
      }
      case "bybit": {
        const c = new Bybit({}, network);
        const params = { symbol, category: "spot" } as const;
        const [info, ticker] = await Promise.all([
          c.getInstrumentsInfo(params),
          c.getTickers(params),
        ]);
        const [r] = info.result.list,
          [t] = ticker.result.list;
        check(
          r.symbol === symbol && t.symbol === symbol && r.status === "Trading",
          "Bybit pair unavailable",
        );
        const lot = r.lotSizeFilter;
        return snapshot(
          r.quoteCoin,
          {
            tick: r.priceFilter.tickSize,
            step: lot.basePrecision,
            minNotional: lot.minOrderAmt,
          },
          t.lastPrice,
          t.bid1Price,
          t.ask1Price,
        );
      }
      case "okx": {
        const c = new Okx({}, network);
        const instId = symbol;
        const [[r], [t]] = await Promise.all([
          c.getInstruments({ instType: "SPOT", instId }),
          c.getTicker({ instId }),
        ]);
        check(
          r.instId === symbol && t.instId === symbol && r.state === "live",
          "OKX pair unavailable",
        );
        return snapshot(
          r.quoteCcy,
          {
            tick: r.tickSz,
            step: r.lotSz,
            minQuantity: r.minSz,
            minNotional: "0",
          },
          t.last,
          t.bidPx,
          t.askPx,
        );
      }
      case "bitget": {
        const c = new Bitget({}, network);
        const [
          {
            data: [r],
          },
          {
            data: [t],
          },
        ] = await Promise.all([
          c.getSpotSymbolInfo({ symbol }),
          c.getSpotTicker({ symbol }),
        ]);
        check(
          r.symbol === symbol && t.symbol === symbol && r.status === "online",
          "Bitget pair unavailable",
        );
        return snapshot(
          r.quoteCoin,
          {
            tick: unit(r.pricePrecision),
            step: unit(r.quantityPrecision),
            minNotional: r.minTradeUSDT,
            minQuantity: r.minTradeAmount,
          },
          t.lastPr,
          t.bidPr,
          t.askPr,
        );
      }
    }
  } catch (e) {
    if (e instanceof GuardError) throw e;
    throw new GuardError(
      exchange + " public SDK request failed or returned unusable market data",
    );
  }
}
