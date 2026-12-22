import { MarketDataProvider } from "./market-data-provider";
import { MassiveMarketData } from "./massive/massive-market-data";
import { SchwabMarketData } from "./schwab/schwab-market-data";
import { RecordedMarketData } from "./recorded/recorded-market-data";

let current: MarketDataProvider | undefined;

const PROVIDERS: Record<string, () => MarketDataProvider> = {
  schwab: () => new SchwabMarketData(),
  massive: () => new MassiveMarketData(),
  polygon: () => new MassiveMarketData(),
  recorded: () => new RecordedMarketData(),
};

/** The providers an admin can pick, in the order the settings page lists them. */
export const PROVIDER_NAMES = ["schwab", "massive", "recorded"] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

/** The provider's name as used everywhere else: lowercase, and `polygon` (Massive's old name) is `massive`. */
export const canonical = (name: string) => {
  const lower = name.trim().toLowerCase();
  return lower === "polygon" ? "massive" : lower;
};

export const isProviderName = (name: unknown): name is ProviderName =>
  typeof name === "string" && (PROVIDER_NAMES as readonly string[]).includes(canonical(name));

/** The admin's choice (app_setting), when there is one; it overrides MARKET_DATA_PROVIDER. */
let selected: ProviderName | undefined;

/**
 * The provider in use: the admin's choice, else MARKET_DATA_PROVIDER (or the older CANDLE_SOURCE),
 * else Schwab. One at a time, for back tests and live runs alike.
 */
export const providerName = (): string =>
  canonical(selected ?? (process.env.MARKET_DATA_PROVIDER || process.env.CANDLE_SOURCE || "schwab"));

/**
 * Uses `name` from now on (undefined: back to .env), and forgets the current provider so the
 * next `marketData()` makes the new one. Back-test workers get the name with each task.
 */
export const selectProvider = (name: string | undefined) => {
  if (name !== undefined && !isProviderName(name)) throw new Error(`Unknown market data provider "${name}"`);
  selected = name === undefined ? undefined : (canonical(name) as ProviderName);
  current = undefined;
};

/** Whether `.env` has what `name` needs to fetch anything. Credentials belong to the install. */
export const providerConfigured = (name: ProviderName, env = process.env): boolean => {
  switch (name) {
    case "schwab":
      return Boolean((env.SCHWAB_APP_KEY || env.CLIENT_ID) && (env.SCHWAB_SECRET || env.APP_SECRET) && (env.SCHWAB_REDIRECT_URI || env.REDIRECT_URI));
    case "massive":
      return Boolean(env.MASSIVE_API_KEY || env.POLYGON_KEY);
    case "recorded":
      return Boolean(env.RECORDED_CANDLES_DIR);
  }
};

/** The provider named `name`, by default the one in use (`providerName`). */
export const createMarketDataProvider = (name = providerName()): MarketDataProvider => {
  const factory = PROVIDERS[name.toLowerCase()];
  if (!factory) {
    throw new Error(
      `Unknown market data provider "${name}". Expected one of: schwab, massive, recorded`,
    );
  }
  return factory();
};


/** The app's market data provider, created on first use. */
export const marketData = (): MarketDataProvider => (current ??= createMarketDataProvider());

/** Forgets the current provider, so the next `marketData()` reads the setting again (tests). */
export const resetMarketData = () => {
  current = undefined;
  selected = undefined;
};
