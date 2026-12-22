import React, { ChangeEvent, useCallback, useEffect, useState } from "react";
import { Button } from "primereact/button";
import { InputText } from "primereact/inputtext";
import { Message } from "primereact/message";
import {
  IAppSettings,
  IProviderSwitch,
  ISchwabStatus,
  IUnsupportedStrategy,
} from "../shared/types";
import { StockAppAPI } from "../shared/utilities/stock-app-api";
import "./settings-page.scss";

const PROVIDER_NAMES: Record<string, string> = {
  schwab: "Schwab (your own developer app)",
  massive: "Massive (formerly Polygon.io)",
  recorded: "Recorded candles (load tests)",
};

/** The server's `{ message }`, or a fallback. */
const errorMessage = (err: unknown, fallback: string): string => {
  const message = (err as { response?: { data?: { message?: unknown } } })
    ?.response?.data?.message;
  return typeof message === "string" && message ? message : fallback;
};

const formatTime = (time: number) => new Date(time).toLocaleString();

const formatDuration = (ms: number) =>
  ms === 0
    ? "no limit"
    : ms % 60_000 === 0
      ? `${ms / 60_000} minutes`
      : `${(ms / 1000).toFixed(0)} seconds`;

const yesNo = (configured: boolean) =>
  configured ? "Set up" : "Not set up";

function SchwabSignIn() {
  const [status, setStatus] = useState<ISchwabStatus | null>(null);
  const [error, setError] = useState("");
  const [pasted, setPasted] = useState("");
  const [waitingForPaste, setWaitingForPaste] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadStatus = useCallback(() => {
    StockAppAPI.getSchwabStatus()
      .then(setStatus)
      .catch((err) =>
        setError(errorMessage(err, "Couldn't read the Schwab sign-in status")),
      );
  }, []);

  useEffect(loadStatus, [loadStatus]);

  const openLogin = async () => {
    setError("");
    try {
      const { url } = await StockAppAPI.getSchwabAuthorizeUrl();
      window.open(url, "_blank", "noopener");
      setWaitingForPaste(true);
    } catch (err) {
      setError(errorMessage(err, "Couldn't get Schwab's login page"));
    }
  };

  const submit = async () => {
    setError("");
    setBusy(true);
    try {
      setStatus(await StockAppAPI.schwabSignIn(pasted.trim()));
      setPasted("");
      setWaitingForPaste(false);
    } catch (err) {
      setError(errorMessage(err, "Sign-in failed"));
    } finally {
      setBusy(false);
    }
  };

  const expiry = status?.signedIn
    ? status.refreshExpiresAt
      ? `Signed in until ${formatTime(status.refreshExpiresAt)}. Schwab ends every sign-in after 7 days.`
      : "Signed in. The expiry is unknown until the next sign-in."
    : "Not signed in. Market data won't load until you sign in.";

  return (
    <section className="settings-section" aria-label="Schwab sign-in">
      <h3>Schwab sign-in</h3>
      {status ? (
        <p data-testid="schwab-status">{expiry}</p>
      ) : (
        !error && <p>Loading…</p>
      )}
      <Button
        label={status?.signedIn ? "Sign in again" : "Sign in to Schwab"}
        onClick={openLogin}
      />
      {waitingForPaste && (
        <div className="paste-step">
          <p>
            Log in on the Schwab page that opened. Schwab then sends the browser
            to your callback address, which won&apos;t load; that is expected.
            Copy that page&apos;s full address and paste it here within about 30
            seconds.
          </p>
          <label htmlFor="schwab-redirect">Address Schwab sent you to</label>
          <InputText
            id="schwab-redirect"
            value={pasted}
            placeholder="https://127.0.0.1/?code=…"
            onChange={(e: ChangeEvent<HTMLInputElement>) =>
              setPasted(e.target.value)
            }
          />
          <Button
            label="Finish sign-in"
            onClick={submit}
            disabled={!pasted.trim() || busy}
          />
        </div>
      )}
      {error && <Message severity="error" text={error} />}
    </section>
  );
}

function UnsupportedList({ strategies }: { strategies: IUnsupportedStrategy[] }) {
  if (!strategies.length) return null;
  return (
    <div data-testid="unsupported">
      <Message
        severity="warn"
        text="These strategies use bar periods this provider doesn't serve. Their back tests and live starts are refused until you change them or switch back."
      />
      <ul>
        {strategies.map((s) => (
          <li key={s.id}>
            {s.name}: no {s.missing.join(" or ")} bars
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The admin's provider switch. Only providers whose credentials are in .env can be picked. */
function ProviderSwitch({
  settings,
  onSwitched,
}: {
  settings: IAppSettings;
  onSwitched: (result: IProviderSwitch) => void;
}) {
  const { provider, choices } = settings.marketData;
  const [picked, setPicked] = useState(provider);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    setError("");
    setBusy(true);
    try {
      onSwitched(await StockAppAPI.switchProvider(picked));
    } catch (err) {
      setError(errorMessage(err, "Couldn't switch the provider"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="provider-switch">
      <label htmlFor="provider-choice">Switch to</label>
      <select
        id="provider-choice"
        value={picked}
        onChange={(e) => setPicked(e.target.value)}
      >
        {choices.map((c) => (
          <option key={c.name} value={c.name} disabled={!c.configured}>
            {PROVIDER_NAMES[c.name] ?? c.name}
            {c.configured ? "" : " (not set up in .env)"}
          </option>
        ))}
      </select>
      <Button
        label="Switch"
        onClick={submit}
        disabled={busy || picked === provider}
      />
      <small>
        End every live run first: each was warmed up on the current
        provider&apos;s data.
      </small>
      {error && <Message severity="error" text={error} />}
    </div>
  );
}

export default function SettingsPage() {
  const [settings, setSettings] = useState<IAppSettings | null>(null);
  const [error, setError] = useState("");
  const [switched, setSwitched] = useState<IProviderSwitch | null>(null);

  const load = useCallback(() => {
    StockAppAPI.getSettings()
      .then(setSettings)
      .catch((err) => setError(errorMessage(err, "Couldn't load settings")));
  }, []);

  useEffect(load, [load]);

  const onSwitched = (result: IProviderSwitch) => {
    setSwitched(result);
    load();
  };

  if (error) {
    return (
      <div className="settings-container">
        <h2>Settings</h2>
        <Message severity="error" text={error} />
      </div>
    );
  }
  if (!settings) {
    return (
      <div className="settings-container">
        <h2>Settings</h2>
        <p>Loading…</p>
      </div>
    );
  }

  const { marketData, alerts, backTests, deployment, isAdmin } = settings;
  const { capabilities } = marketData;
  return (
    <div className="settings-container">
      <h2>Settings</h2>
      <p className="settings-note">
        These come from the server&apos;s <code>.env</code> file. Change them
        there and restart the app. The install&apos;s admin can also switch the
        data provider here.
      </p>

      <section className="settings-section" aria-label="Market data">
        <h3>Market data</h3>
        <dl>
          <dt>Provider</dt>
          <dd data-testid="provider">
            {PROVIDER_NAMES[marketData.provider] ?? marketData.provider}
          </dd>
          <dt>Data</dt>
          <dd data-testid="provider-timing">
            {capabilities.realTime ? "Real-time" : "Delayed"}
          </dd>
          <dt>Bar periods</dt>
          <dd data-testid="provider-periods">
            {capabilities.periods.length ? capabilities.periods.join(", ") : "none"}
          </dd>
          <dt>Prices in alerts</dt>
          <dd data-testid="provider-prices">
            {capabilities.displayPrices ? "Shown" : "Left out (the data license doesn't allow them)"}
          </dd>
        </dl>
        {switched && (
          <Message
            severity="success"
            text={`Switched to ${PROVIDER_NAMES[switched.provider] ?? switched.provider}.${
              switched.othersUnsupported
                ? ` ${switched.othersUnsupported} of other users' strategies can't run on it.`
                : ""
            }`}
          />
        )}
        <UnsupportedList strategies={marketData.unsupported} />
        {isAdmin ? (
          <ProviderSwitch settings={settings} onSwitched={onSwitched} />
        ) : (
          <small>Only the install&apos;s admin can switch the provider.</small>
        )}
      </section>

      {marketData.schwabSignIn && <SchwabSignIn />}

      <section className="settings-section" aria-label="Alerts">
        <h3>Alerts</h3>
        <dl>
          <dt>Email (Mailgun)</dt>
          <dd data-testid="alert-email">{yesNo(alerts.email)}</dd>
          <dt>Text message (Twilio)</dt>
          <dd data-testid="alert-sms">{yesNo(alerts.sms)}</dd>
          <dt>Entry and exit alerts</dt>
          <dd data-testid="alert-digest">
            {alerts.digestMs === 0
              ? "Sent at once"
              : `After one goes out, later ones wait ${formatDuration(alerts.digestMs)} and are sent together`}
          </dd>
        </dl>
        <small>
          Email needs <code>MAILGUN_API_KEY</code>, <code>MAILGUN_DOMAIN</code>,{" "}
          <code>NOTIFY_EMAIL_FROM</code> and <code>NOTIFY_EMAIL_TO</code>.
        </small>
      </section>

      <section className="settings-section" aria-label="Back tests">
        <h3>Back tests</h3>
        <dl>
          <dt>Profile</dt>
          <dd>{deployment}</dd>
          <dt>Running at once</dt>
          <dd>
            {backTests.workers === 0
              ? "1 (on the main thread)"
              : backTests.workers}
          </dd>
          <dt>Per user</dt>
          <dd>{backTests.perUser === 0 ? "no limit" : backTests.perUser}</dd>
          <dt>Time limit</dt>
          <dd>{formatDuration(backTests.timeoutMs)}</dd>
        </dl>
      </section>
    </div>
  );
}
