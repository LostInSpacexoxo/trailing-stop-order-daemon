export { RestClient as Gate } from "gateio-api";
export { SpotClient as Kucoin } from "kucoin-api";
export { CBAdvancedTradeClient as Coinbase } from "coinbase-api";
export { RestClient as Hyperliquid } from "@siebly/hyperliquid-api";
export { SpotClient as Kraken } from "@siebly/kraken-api";
export { SpotClient as Htx } from "@siebly/htx-api";
export { MainClient as Binance } from "binance";
export { RestClientV5 as Bybit } from "bybit-api";
export { RestClient as Okx } from "okx-api";
export { RestClientV2 as Bitget } from "bitget-api";

export const network = { timeout: 10000, maxRedirects: 0 };
