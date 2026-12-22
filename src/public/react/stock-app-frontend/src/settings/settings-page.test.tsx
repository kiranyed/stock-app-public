import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import SettingsPage from "./settings-page";
import { StockAppAPI } from "../shared/utilities/stock-app-api";
import { IAppSettings } from "../shared/types";
import type { Mocked } from "vitest";

vi.mock("../shared/utilities/stock-app-api");

const api = StockAppAPI as Mocked<typeof StockAppAPI>;

const ALL = ["1-minute", "5-minute", "10-minute", "30-minute", "60-minute", "daily"];
const marketData = (
  overrides: Partial<IAppSettings["marketData"]> = {},
): IAppSettings["marketData"] => ({
  provider: "schwab",
  schwabSignIn: true,
  capabilities: { periods: ALL, realTime: true, displayPrices: true },
  choices: [
    { name: "schwab", configured: true },
    { name: "massive", configured: true },
    { name: "recorded", configured: false },
  ],
  unsupported: [],
  ...overrides,
});
const settings = (overrides: Partial<IAppSettings> = {}): IAppSettings => ({
  deployment: "self-hosted",
  isAdmin: true,
  marketData: marketData(),
  alerts: { email: true, sms: false, digestMs: 300_000 },
  backTests: { workers: 3, perUser: 0, timeoutMs: 600_000 },
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  api.getSchwabStatus.mockResolvedValue({
    signedIn: false,
    refreshExpiresAt: null,
    accessExpiresAt: null,
  });
});

describe("SettingsPage", () => {
  it("shows the provider, alert channels and back-test settings", async () => {
    api.getSettings.mockResolvedValue(settings());
    render(<SettingsPage />);
    expect(await screen.findByTestId("provider")).toHaveTextContent("Schwab");
    expect(screen.getByTestId("alert-email")).toHaveTextContent("Set up");
    expect(screen.getByTestId("alert-sms")).toHaveTextContent("Not set up");
    expect(screen.getByText("10 minutes")).toBeInTheDocument();
    expect(screen.getByText("no limit")).toBeInTheDocument();
  });

  it("shows the Schwab status, and no Schwab section for Massive", async () => {
    api.getSettings.mockResolvedValue(settings());
    const { unmount } = render(<SettingsPage />);
    expect(await screen.findByTestId("schwab-status")).toHaveTextContent(
      "Not signed in",
    );
    unmount();

    api.getSettings.mockResolvedValue(
      settings({ marketData: marketData({ provider: "massive", schwabSignIn: false }) }),
    );
    render(<SettingsPage />);
    expect(await screen.findByTestId("provider")).toHaveTextContent("Massive");
    expect(screen.queryByLabelText("Schwab sign-in")).not.toBeInTheDocument();
  });

  it("signs in by opening Schwab's page and posting the pasted address", async () => {
    api.getSettings.mockResolvedValue(settings());
    api.getSchwabAuthorizeUrl.mockResolvedValue({
      url: "https://api.schwabapi.com/v1/oauth/authorize?x=1",
    });
    api.schwabSignIn.mockResolvedValue({
      signedIn: true,
      refreshExpiresAt: Date.UTC(2026, 10, 30),
      accessExpiresAt: null,
    });
    const open = vi.spyOn(window, "open").mockReturnValue(null);

    render(<SettingsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in to Schwab" }));
    await waitFor(() =>
      expect(open).toHaveBeenCalledWith(
        "https://api.schwabapi.com/v1/oauth/authorize?x=1",
        "_blank",
        "noopener",
      ),
    );

    fireEvent.change(await screen.findByLabelText("Address Schwab sent you to"), {
      target: { value: " https://127.0.0.1/?code=abc " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Finish sign-in" }));
    await waitFor(() =>
      expect(api.schwabSignIn).toHaveBeenCalledWith("https://127.0.0.1/?code=abc"),
    );
    expect(await screen.findByTestId("schwab-status")).toHaveTextContent(
      "Signed in until",
    );
  });

  it("shows the server's message when sign-in fails", async () => {
    api.getSettings.mockResolvedValue(settings());
    api.getSchwabAuthorizeUrl.mockResolvedValue({ url: "https://x" });
    api.schwabSignIn.mockRejectedValue({
      response: { data: { message: "Schwab rejected the code." } },
    });
    vi.spyOn(window, "open").mockReturnValue(null);

    render(<SettingsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in to Schwab" }));
    fireEvent.change(await screen.findByLabelText("Address Schwab sent you to"), {
      target: { value: "https://127.0.0.1/?code=old" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Finish sign-in" }));
    expect(await screen.findByText("Schwab rejected the code.")).toBeInTheDocument();
  });

  it("shows an error when settings can't load", async () => {
    api.getSettings.mockRejectedValue(new Error("network"));
    render(<SettingsPage />);
    expect(await screen.findByText("Couldn't load settings")).toBeInTheDocument();
  });

  it("shows what the provider supports, and how long alerts wait for a digest", async () => {
    api.getSettings.mockResolvedValue(
      settings({
        marketData: marketData({
          provider: "massive",
          schwabSignIn: false,
          capabilities: { periods: ["daily"], realTime: false, displayPrices: false },
        }),
      }),
    );
    render(<SettingsPage />);
    expect(await screen.findByTestId("provider-timing")).toHaveTextContent("Delayed");
    expect(screen.getByTestId("provider-periods")).toHaveTextContent("daily");
    expect(screen.getByTestId("provider-prices")).toHaveTextContent("Left out");
    expect(screen.getByTestId("alert-digest")).toHaveTextContent("wait 5 minutes");
  });

  it("lists your strategies the provider can't run", async () => {
    api.getSettings.mockResolvedValue(
      settings({ marketData: marketData({ unsupported: [{ id: 4, name: "Scalper", missing: ["1-minute"] }] }) }),
    );
    render(<SettingsPage />);
    expect(await screen.findByTestId("unsupported")).toHaveTextContent("Scalper: no 1-minute bars");
  });

  it("lets the admin switch to a provider that is set up, then reloads", async () => {
    api.getSettings.mockResolvedValue(settings());
    api.switchProvider.mockResolvedValue({ provider: "massive", unsupported: [], othersUnsupported: 2 });
    render(<SettingsPage />);
    const select = (await screen.findByLabelText("Switch to")) as HTMLSelectElement;
    expect(screen.getByRole("option", { name: /Recorded.*not set up/ })).toBeDisabled();
    const button = screen.getByRole("button", { name: "Switch" });
    expect(button).toBeDisabled(); // already on Schwab
    fireEvent.change(select, { target: { value: "massive" } });
    fireEvent.click(button);
    expect(await screen.findByText(/Switched to Massive.*2 of other users' strategies/)).toBeInTheDocument();
    expect(api.switchProvider).toHaveBeenCalledWith("massive");
    await waitFor(() => expect(api.getSettings).toHaveBeenCalledTimes(2));
  });

  it("shows why a switch was refused", async () => {
    api.getSettings.mockResolvedValue(settings());
    api.switchProvider.mockRejectedValue({
      response: { data: { message: "End the live runs first (ids 12): each was warmed up on schwab's data." } },
    });
    render(<SettingsPage />);
    fireEvent.change(await screen.findByLabelText("Switch to"), { target: { value: "massive" } });
    fireEvent.click(screen.getByRole("button", { name: "Switch" }));
    expect(await screen.findByText(/End the live runs first/)).toBeInTheDocument();
  });

  it("has no switch for anyone but the admin", async () => {
    api.getSettings.mockResolvedValue(settings({ isAdmin: false }));
    render(<SettingsPage />);
    expect(await screen.findByText(/Only the install's admin can switch/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Switch to")).not.toBeInTheDocument();
  });
});
