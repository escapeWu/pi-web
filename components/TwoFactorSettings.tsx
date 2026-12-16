"use client";

import { useEffect, useRef, useState, type FormEvent, type Ref } from "react";
import { useI18n } from "@/hooks/useI18n";
import { ConfigButton } from "./SettingsUi";
import {
  groupSecret,
  isCodeComplete,
  loadTwoFactorStatus,
  normalizeCodeInput,
  postTwoFactor,
  twoFactorFailureText,
  type TwoFactorEnrollment,
  type TwoFactorFailureText,
} from "./two-factor-settings-helpers";

type Mode = "enable" | "rebind" | "disable";

type Step =
  | { kind: "idle" }
  | { kind: "verify"; mode: Mode }
  | { kind: "scan"; mode: "enable" | "rebind"; enrollment: TwoFactorEnrollment };

/**
 * Settings › General › Two-factor login: turn it on, change the authenticator, turn
 * it off. Each way in asks for the password again (and, while a factor is set, a
 * code from it): a session alone does not change how the instance is logged into.
 * Turning it on or changing it shows a QR code for an authenticator app, and the
 * secret is kept only once a code from that app is entered. The route decides all
 * of it; see `app/api/web-auth/two-factor/route.ts`.
 */
export function TwoFactorSettings() {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [password, setPassword] = useState("");
  const [currentCode, setCurrentCode] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const firstFieldRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    void loadTwoFactorStatus().then((status) => {
      if (!cancelled && status?.available) setEnabled(status.enabled);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (step.kind !== "idle") firstFieldRef.current?.focus();
  }, [step.kind]);

  if (enabled === null) return null;

  const message = (text: TwoFactorFailureText) =>
    text.key === "auth.tooManyAttempts" ? t(text.key, { seconds: text.seconds }) : t(text.key);

  const reset = (next: Step = { kind: "idle" }) => {
    setStep(next);
    setPassword("");
    setCurrentCode("");
    setCode("");
    setError("");
  };

  const start = (mode: Mode) => {
    setNotice("");
    reset({ kind: "verify", mode });
  };

  const verify = async (event: FormEvent, mode: Mode) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const result = await postTwoFactor<TwoFactorEnrollment>({
      action: mode === "disable" ? "disable" : "begin",
      password,
      ...(enabled ? { currentCode } : {}),
    });
    setBusy(false);
    if (!result.ok) {
      setError(message(twoFactorFailureText(result)));
      return;
    }
    if (mode === "disable") {
      setEnabled(false);
      setNotice(t("settings.twoFactorDisabledDone"));
      reset();
      return;
    }
    reset({ kind: "scan", mode, enrollment: result.data });
  };

  const confirm = async (event: FormEvent, mode: "enable" | "rebind") => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const result = await postTwoFactor<{ ok: true }>({ action: "confirm", code });
    setBusy(false);
    if (!result.ok) {
      const text = twoFactorFailureText(result);
      setError(message(text));
      if (text.key === "settings.twoFactorExpired") reset();
      else setCode("");
      return;
    }
    setEnabled(true);
    setNotice(t(mode === "enable" ? "settings.twoFactorEnabledDone" : "settings.twoFactorChangedDone"));
    reset();
  };

  const codeInput = (id: string, label: string, value: string, onChange: (value: string) => void, ref?: Ref<HTMLInputElement>) => (
    <div className="config-field">
      <label className="config-field-label" htmlFor={id}>{label}</label>
      <input
        id={id}
        ref={ref}
        className="settings-two-factor-input is-code"
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={7}
        placeholder="123456"
        value={value}
        onChange={(event) => onChange(normalizeCodeInput(event.target.value))}
        disabled={busy}
      />
    </div>
  );

  return (
    <div className="settings-two-factor">
      <h3 className="settings-general-heading">{t("settings.twoFactor")}</h3>
      <p id="settings-two-factor-description" className="settings-general-description">
        {t("settings.twoFactorDescription")}
      </p>

      {step.kind === "idle" && (
        <>
          <div className="settings-two-factor-status">
            <span className={`settings-two-factor-badge${enabled ? " is-on" : ""}`}>
              {enabled ? t("settings.twoFactorStatusOn") : t("settings.twoFactorStatusOff")}
            </span>
            {enabled ? (
              <>
                <ConfigButton variant="secondary" onClick={() => start("rebind")}>
                  {t("settings.twoFactorRebind")}
                </ConfigButton>
                <ConfigButton variant="secondary" onClick={() => start("disable")}>
                  {t("settings.twoFactorDisable")}
                </ConfigButton>
              </>
            ) : (
              <ConfigButton variant="primary" onClick={() => start("enable")}>
                {t("settings.twoFactorEnable")}
              </ConfigButton>
            )}
          </div>
          {notice && <p role="status" className="settings-two-factor-notice">{notice}</p>}
          {enabled && <p className="settings-general-description settings-two-factor-note">{t("settings.twoFactorLostDevice")}</p>}
        </>
      )}

      {step.kind === "verify" && (
        <form className="settings-two-factor-form" onSubmit={(event) => void verify(event, step.mode)}>
          <div className="config-field">
            <label className="config-field-label" htmlFor="settings-two-factor-password">{t("settings.twoFactorPassword")}</label>
            <input
              id="settings-two-factor-password"
              ref={firstFieldRef}
              className="settings-two-factor-input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={busy}
            />
          </div>
          {enabled && codeInput(
            "settings-two-factor-current-code",
            t("settings.twoFactorCurrentCode"),
            currentCode,
            setCurrentCode,
          )}
          <div className="settings-two-factor-actions">
            <ConfigButton
              type="submit"
              variant={step.mode === "disable" ? "danger" : "primary"}
              disabled={busy || !password || (enabled === true && !isCodeComplete(currentCode))}
            >
              {step.mode === "disable" ? t("settings.twoFactorDisable") : t("settings.twoFactorContinue")}
            </ConfigButton>
            <ConfigButton variant="ghost" disabled={busy} onClick={() => reset()}>
              {t("settings.twoFactorCancel")}
            </ConfigButton>
          </div>
        </form>
      )}

      {step.kind === "scan" && (
        <form className="settings-two-factor-form" onSubmit={(event) => void confirm(event, step.mode)}>
          <p className="settings-two-factor-step">{t("settings.twoFactorScan")}</p>
          <div className="settings-two-factor-scan">
            {/* A data URL on its own white ground, so a dark theme does not invert the code. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="settings-two-factor-qr" src={step.enrollment.qr} alt={t("settings.twoFactorQrAlt")} width={176} height={176} />
            <div className="settings-two-factor-key">
              <span className="config-field-label">{t("settings.twoFactorKey")}</span>
              <code>{groupSecret(step.enrollment.secret)}</code>
            </div>
          </div>
          {codeInput(
            "settings-two-factor-confirm-code",
            t("settings.twoFactorConfirmCode"),
            code,
            setCode,
            firstFieldRef,
          )}
          <div className="settings-two-factor-actions">
            <ConfigButton type="submit" variant="primary" disabled={busy || !isCodeComplete(code)}>
              {t("settings.twoFactorConfirm")}
            </ConfigButton>
            <ConfigButton variant="ghost" disabled={busy} onClick={() => reset()}>
              {t("settings.twoFactorCancel")}
            </ConfigButton>
          </div>
        </form>
      )}

      {error && <p role="alert" className="settings-general-error">{error}</p>}
    </div>
  );
}
