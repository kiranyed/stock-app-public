import { configuredNotifiers } from "../notify/notifiers";
import { marketData } from "../providers/market-data";
import { periodLabel } from "../providers/market-data-provider";
import UserRepository from "../shared/services/repos/user-repository";
import { Deployment, settings } from "../shared/settings";
import { IProviderChoice, IUnsupportedStrategy, ProviderService } from "./provider-service";

/** The install's settings, as the settings page shows them. */
export interface IAppSettings {
  deployment: Deployment;
  /** Whether the caller is the install's admin, who can switch the provider. */
  isAdmin: boolean;
  marketData: {
    /** schwab, massive or recorded */
    provider: string;
    /** true when the provider needs the Schwab sign-in (GET /api/schwab/status) */
    schwabSignIn: boolean;
    /** What the provider declares: the bar periods it serves, real-time or delayed, and whether alerts may show prices. */
    capabilities: { periods: string[]; realTime: boolean; displayPrices: boolean };
    /** Every provider, and whether `.env` has its credentials (only those can be switched to). */
    choices: IProviderChoice[];
    /** The caller's strategies this provider can't run. */
    unsupported: IUnsupportedStrategy[];
  };
  /** Which alert channels have their settings in .env, and how long entry and exit alerts wait to go out together. */
  alerts: { email: boolean; sms: boolean; digestMs: number };
  backTests: { workers: number; perUser: number; timeoutMs: number };
}

/**
 * Settings belong to the install, not to a user (REFACTOR.md §6, "Two deployment profiles"), so
 * every logged-in user sees the same values, except their own strategies the provider can't run.
 * That is also why this returns no keys, addresses or phone numbers, only whether each one is set.
 */
export class SettingsService {
  static async get(userId: number): Promise<IAppSettings> {
    const current = settings();
    const provider = marketData();
    const channels = configuredNotifiers().map((n) => n.channel);
    const [isAdmin, unsupported] = await Promise.all([
      UserRepository.isAdmin(userId),
      ProviderService.unsupported(userId, provider),
    ]);
    const { periods, realTime, displayPrices } = provider.capabilities;
    return {
      deployment: current.deployment,
      isAdmin,
      marketData: {
        provider: provider.name,
        schwabSignIn: provider.name === "schwab",
        capabilities: { periods: periods.map(periodLabel), realTime, displayPrices },
        choices: ProviderService.choices(),
        unsupported: unsupported.map(({ id, name, missing }) => ({ id, name, missing })),
      },
      // the channels the alert outbox will actually send on (a setting it rejects counts as not set up)
      alerts: { email: channels.includes("email"), sms: channels.includes("sms"), digestMs: current.alertDigestMs },
      backTests: {
        workers: current.backTestWorkers,
        perUser: current.backTestsPerUser,
        timeoutMs: current.backTestTimeoutMs,
      },
    };
  }
}
