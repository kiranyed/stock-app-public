import { Request, Response } from "express";
import { StatusCodes } from "http-status-codes";
import type { Mocked } from "vitest";
import { resetMarketData } from "../../providers/market-data";
import { getSettings } from "../../routers/settings-router";
import { SettingsService } from "../../services/settings-service";
import UserRepository from "../../shared/services/repos/user-repository";
import StrategyRepository from "../../shared/services/repos/strategy-repository";

vi.mock("../../shared/services/repos/user-repository");
vi.mock("../../shared/services/repos/strategy-repository");
const users = UserRepository as Mocked<typeof UserRepository>;
const strategies = StrategyRepository as Mocked<typeof StrategyRepository>;

const ENV_KEYS = [
  "DEPLOYMENT",
  "MARKET_DATA_PROVIDER",
  "CANDLE_SOURCE",
  "BACKTEST_WORKERS",
  "BACKTEST_MAX_PER_USER",
  "BACKTEST_TIMEOUT_MS",
  "ALERT_DIGEST_MS",
  "MAILGUN_API_KEY",
  "MAILGUN_DOMAIN",
  "NOTIFY_EMAIL_FROM",
  "NOTIFY_EMAIL_TO",
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_FROM_NUMBER",
  "NOTIFY_SMS_TO",
  "SCHWAB_APP_KEY",
  "SCHWAB_SECRET",
  "SCHWAB_REDIRECT_URI",
  "MASSIVE_API_KEY",
  "POLYGON_KEY",
  "RECORDED_CANDLES_DIR",
  "CLIENT_ID",
  "APP_SECRET",
  "REDIRECT_URI",
];
const saved: Record<string, string | undefined> = {};
const USER = 1;

beforeEach(() => {
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  resetMarketData();
  vi.clearAllMocks();
  users.isAdmin.mockResolvedValue(true);
  strategies.getAllStrategies.mockResolvedValue([]);
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  resetMarketData();
});

describe("SettingsService.get", () => {
  it("shows the self-hosted defaults with Schwab data and no alert channels", async () => {
    process.env.BACKTEST_WORKERS = "2";
    expect(await SettingsService.get(USER)).toEqual({
      deployment: "self-hosted",
      isAdmin: true,
      marketData: {
        provider: "schwab",
        schwabSignIn: true,
        capabilities: {
          periods: ["1-minute", "5-minute", "10-minute", "30-minute", "60-minute", "daily"],
          realTime: true,
          displayPrices: true,
        },
        choices: [
          { name: "schwab", configured: false },
          { name: "massive", configured: false },
          { name: "recorded", configured: false },
        ],
        unsupported: [],
      },
      alerts: { email: false, sms: false, digestMs: 300_000 },
      backTests: { workers: 2, perUser: 0, timeoutMs: 600_000 },
    });
    expect(users.isAdmin).toHaveBeenCalledWith(USER);
    expect(strategies.getAllStrategies).toHaveBeenCalledWith(USER);
  });

  it("shows the provider in use; Massive needs no Schwab sign-in and is delayed", async () => {
    process.env.MARKET_DATA_PROVIDER = "massive";
    expect((await SettingsService.get(USER)).marketData).toMatchObject({
      provider: "massive",
      schwabSignIn: false,
      capabilities: { realTime: false },
    });
    resetMarketData();
    delete process.env.MARKET_DATA_PROVIDER;
    process.env.CANDLE_SOURCE = "polygon";
    expect((await SettingsService.get(USER)).marketData.provider).toBe("massive");
  });

  it("says which providers have their credentials, and whether the caller is the admin", async () => {
    Object.assign(process.env, { SCHWAB_APP_KEY: "k", SCHWAB_SECRET: "s", SCHWAB_REDIRECT_URI: "https://127.0.0.1", MASSIVE_API_KEY: "m" });
    users.isAdmin.mockResolvedValue(false);
    const result = await SettingsService.get(USER);
    expect(result.isAdmin).toBe(false);
    expect(result.marketData.choices).toEqual([
      { name: "schwab", configured: true },
      { name: "massive", configured: true },
      { name: "recorded", configured: false },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/"(k|s|m)"/);
  });

  it("says which alert channels are set up, but never their keys or addresses", async () => {
    Object.assign(process.env, {
      MAILGUN_API_KEY: "key-secret",
      MAILGUN_DOMAIN: "mg.example.com",
      NOTIFY_EMAIL_FROM: "app@example.com",
      NOTIFY_EMAIL_TO: "me@example.com",
      TWILIO_ACCOUNT_SID: "AC123",
      ALERT_DIGEST_MS: "0",
    });
    const result = await SettingsService.get(USER);
    expect(result.alerts).toEqual({ email: true, sms: false, digestMs: 0 });
    const text = JSON.stringify(result);
    for (const secret of ["key-secret", "mg.example.com", "me@example.com", "AC123"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("shows the hosted profile's limits", async () => {
    process.env.DEPLOYMENT = "hosted";
    expect(await SettingsService.get(USER)).toMatchObject({
      deployment: "hosted",
      backTests: { perUser: 2, timeoutMs: 300_000 },
    });
  });
});

describe("GET /api/settings", () => {
  const call = async () => {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();
    await getSettings({ headers: { "user-id": String(USER) } } as unknown as Request, res as unknown as Response, next);
    return { res, next };
  };

  it("answers with the settings", async () => {
    const { res } = await call();
    expect(res.status).toHaveBeenCalledWith(StatusCodes.OK);
    expect(res.json.mock.calls[0][0]).toMatchObject({ deployment: "self-hosted" });
  });

  it("passes a bad setting to the error handler", async () => {
    process.env.DEPLOYMENT = "cloud";
    const { res, next } = await call();
    expect(res.json).not.toHaveBeenCalled();
    expect(next.mock.calls[0][0]).toBeInstanceOf(Error);
  });
});
