import Error400 from "../errors/error-400";
import Error403 from "../errors/error-403";
import Error409 from "../errors/error-409";
import StrategyMapper from "../mappers/strategy-mapper";
import { MarketDataProvider, periodLabel } from "../providers/market-data-provider";
import {
  PROVIDER_NAMES,
  ProviderName,
  canonical,
  createMarketDataProvider,
  isProviderName,
  marketData,
  providerConfigured,
  providerName,
  selectProvider,
} from "../providers/market-data";
import AppSettingRepository from "../shared/services/repos/app-setting-repository";
import RunRepository from "../shared/services/repos/run-repository";
import StrategyRepository from "../shared/services/repos/strategy-repository";
import UserRepository from "../shared/services/repos/user-repository";
import { strategyPeriods } from "./strategy-validation";

const SETTING = "market_data_provider";

/** A saved strategy the provider can't run: the bar periods it reads that the provider doesn't serve. */
export interface IUnsupportedStrategy {
  id: number;
  name: string;
  missing: string[];
}

export interface IProviderChoice {
  name: ProviderName;
  /** Whether `.env` has its credentials; only those can be switched to. */
  configured: boolean;
}

export interface ISwitchResult {
  provider: string;
  /** The admin's own strategies the new provider can't run. Their back tests and live starts are refused. */
  unsupported: IUnsupportedStrategy[];
  /** How many other users' strategies it can't run (their names aren't the admin's to see). */
  othersUnsupported: number;
}

type DataSource = Pick<MarketDataProvider, "capabilities">;

/** The periods of `entity` that `provider` doesn't serve, as labels ("1-minute"). */
const missingPeriods = (strategy: Parameters<typeof strategyPeriods>[0], provider: DataSource) =>
  strategyPeriods(strategy)
    .filter((p) => !provider.capabilities.periods.includes(p))
    .map(periodLabel);

/**
 * The install's market data provider: one at a time, for back tests and live runs alike. The
 * admin (the first user) can switch it in the app; the choice is stored in `app_setting` and
 * overrides MARKET_DATA_PROVIDER. Credentials stay in `.env`: they belong to the install.
 */
export class ProviderService {
  /** At startup, in each process: uses the stored choice, and warns about strategies it can't run. */
  static async load(): Promise<void> {
    const stored = await AppSettingRepository.get(SETTING);
    if (stored && isProviderName(stored)) selectProvider(stored);
    else if (stored) console.warn(`[provider] ignoring the stored provider "${stored}"; using ${providerName()} from .env`);
    const unsupported = await this.unsupported();
    if (unsupported.length) {
      console.warn(
        `[provider] ${unsupported.length} saved ${unsupported.length === 1 ? "strategy uses" : "strategies use"} bar periods ` +
          `${providerName()} doesn't serve; their back tests and live starts will be refused: ` +
          unsupported.map((s) => s.id).join(", "),
      );
    }
  }

  /** Every provider, and whether `.env` has its credentials. */
  static choices(): IProviderChoice[] {
    return PROVIDER_NAMES.map((name) => ({ name, configured: providerConfigured(name) }));
  }

  /** Saved strategies (every user's, or one user's) that `provider` can't run. */
  static async unsupported(
    userId?: number,
    provider: DataSource = marketData(),
  ): Promise<(IUnsupportedStrategy & { userId: number })[]> {
    const entities =
      userId === undefined ? await StrategyRepository.getEveryStrategy() : await StrategyRepository.getAllStrategies(userId);
    return entities.flatMap((entity) => {
      const missing = missingPeriods(StrategyMapper.convertEntityToStrategy(entity), provider);
      return missing.length ? [{ id: entity.id, name: entity.name, missing, userId: entity.user_id }] : [];
    });
  }

  /**
   * Switches the install to `name` (admin only) and re-checks every saved strategy against it.
   * - 403 for anyone but the admin;
   * - 400 for an unknown provider, or one whose credentials aren't in `.env`;
   * - 409 while any run is active or paused: each was warmed up on the old provider's bars, so the
   *   switch waits until they're ended.
   * Strategies the new provider can't run don't stop the switch; they're listed, and their back
   * tests and live starts are refused (ScreenerJobService). A back test already running finishes
   * on the old provider.
   */
  static async switchTo(userId: number, name: unknown): Promise<ISwitchResult> {
    if (!(await UserRepository.isAdmin(userId))) throw new Error403("Only the install's admin can change the data provider.");
    if (!isProviderName(name)) throw new Error400(`provider must be one of ${PROVIDER_NAMES.join(", ")}`);
    const chosen = canonical(name) as ProviderName;
    if (!providerConfigured(chosen)) {
      throw new Error400(`${chosen} isn't set up: add its credentials to the server's .env and restart the app first.`);
    }
    const next = chosen === providerName() ? marketData() : createMarketDataProvider(chosen);
    if (chosen !== providerName()) {
      const runs = await RunRepository.getUnfinishedRuns(Number.MAX_SAFE_INTEGER);
      if (runs.length) {
        throw new Error409(
          `End the live runs first (ids ${runs.map((r) => r.id).join(", ")}): each was warmed up on ${providerName()}'s data.`,
        );
      }
      await AppSettingRepository.set(SETTING, chosen, userId);
      selectProvider(chosen);
      console.log(`[provider] switched to ${chosen} by user ${userId}`);
    }
    const all = await this.unsupported(undefined, next);
    return {
      provider: chosen,
      unsupported: all.filter((s) => s.userId === userId).map(({ id, name: strategyName, missing }) => ({ id, name: strategyName, missing })),
      othersUnsupported: all.filter((s) => s.userId !== userId).length,
    };
  }
}
