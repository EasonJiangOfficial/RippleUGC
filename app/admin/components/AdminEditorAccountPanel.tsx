"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/shadcn/button";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Check, Copy } from "lucide-react";
import type { EditorAccountDetails, EditorAccountResponse } from "@/lib/admin/person-report-types";

const day = (value: string | null) => (value ? new Date(value).toLocaleDateString() : "—");
const moment = (value: string | null, never = "Never recorded") => (value ? new Date(value).toLocaleString() : never);
const providerLabel = (provider: string) => ({ google: "Google" }[provider] || provider.charAt(0).toUpperCase() + provider.slice(1));
const stateLabel = { active: "Active", pending: "Pending", revoked: "Revoked" } as const;

function Field({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return <div className={`min-w-0 rounded-md border border-themed bg-[var(--surface-secondary)] p-2.5 ${wide ? "sm:col-span-2" : ""}`}>
    <dt className="text-xs text-themed-muted">{label}</dt>
    <dd className="mt-0.5 break-words text-sm text-themed">{children}</dd>
  </div>;
}

function CopyButton({ value, label, text = "Copy", iconOnPhone = false }: { value: string; label: string; text?: string; iconOnPhone?: boolean }) {
  const [copied, setCopied] = useState(false);
  return <Button size="compact" variant="outline" aria-label={label} onClick={() => {
    navigator.clipboard?.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => undefined);
  }} className={iconOnPhone ? "shrink-0 px-2 sm:px-3" : "shrink-0"}>
    {iconOnPhone && (copied ? <Check aria-hidden className="sm:hidden" /> : <Copy aria-hidden className="sm:hidden" />)}
    <span className={iconOnPhone ? "hidden sm:inline" : undefined}>{copied ? "Copied" : text}</span>
  </Button>;
}

export const LOGIN_URL = "https://www.rippleugc.com/login";

/**
 * The ONE place an admin sees a password in plaintext: right after they set it
 * (create) or reset it. Held in component state only, so it is gone when the
 * panel unmounts. Used by the editor Account tab and the Add editor form.
 */
export function ShownOnceCredentials({ title, email, password, passwordLabel, onHide }: {
  title: string; email: string; password: string; passwordLabel: string; onHide: () => void;
}) {
  const rows = [{ label: "Login page", value: LOGIN_URL }, { label: "Email", value: email }, { label: passwordLabel, value: password }];
  const handover = `Log in at ${LOGIN_URL}\nEmail: ${email}\nPassword: ${password}\nUse the full email address, not a username. On a new device, enter the 6-digit code Ripple emails you.`;
  return <div role="status" data-testid="shown-once-credentials" className="space-y-2 rounded-md border border-[var(--color-primary)] p-3">
    <p className="text-xs font-medium text-themed">{title}</p>
    <dl className="space-y-1.5">
      {rows.map((row) => <div key={row.label} className="flex min-w-0 items-center justify-between gap-2 rounded-md bg-[var(--surface-secondary)] px-3 py-2">
        <div className="min-w-0"><dt className="text-xs text-themed-muted">{row.label}</dt><dd>{row.label === passwordLabel
          ? <code data-testid="temporary-password" className="break-all font-mono text-xs text-themed sm:text-sm">{row.value}</code>
          : <span className="break-all text-xs text-themed sm:text-sm">{row.value.replace(/^https:\/\//, "")}</span>}</dd></div>
        <CopyButton value={row.value} label={`Copy ${row.label.toLowerCase()}`} iconOnPhone />
      </div>)}
    </dl>
    <p className="text-xs text-themed-muted">The editor signs in with the full email address, not a username. On a new device Ripple emails them a 6-digit code to enter.</p>
    <p className="text-xs text-themed-muted">Shown once. Copy it now and send it to the editor privately. It is gone when you leave this page.</p>
    <div className="flex flex-wrap gap-2">
      <CopyButton value={handover} label="Copy login details" text="Copy all" />
      <Button size="compact" variant="ghost" onClick={onHide}>Hide</Button>
    </div>
  </div>;
}

function signInMethods(account: EditorAccountDetails) {
  const methods = account.passwordSet ? ["Email and password"] : [];
  return [...methods, ...account.signInProviders.map(providerLabel)].join(" · ") || "None";
}

export function AdminEditorAccountPanel({ userId }: { userId: string }) {
  const [data, setData] = useState<EditorAccountResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"temporary" | "email" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [temporaryPassword, setTemporaryPassword] = useState<string | null>(null);
  const [emailedTo, setEmailedTo] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    fetch(`/api/admin/people/${encodeURIComponent(userId)}/account`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Could not load account details.");
        return body as EditorAccountResponse;
      })
      .then((body) => { if (!controller.signal.aborted) setData(body); })
      .catch((cause) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not load account details."); });
    return () => controller.abort();
  }, [userId, revision]);

  async function run(action: "temporary" | "email") {
    setBusy(action);
    setActionError(null);
    setEmailedTo(null);
    try {
      const response = await fetch(`/api/admin/people/${encodeURIComponent(userId)}/account`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "The reset did not go through.");
      if (action === "temporary") { setTemporaryPassword(body.temporaryPassword); setConfirming(false); }
      else setEmailedTo(body.emailedTo);
      setRevision((value) => value + 1);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "The reset did not go through.");
    } finally {
      setBusy(null);
    }
  }

  if (error) return <Card role="alert" className="space-y-2 border-[var(--color-danger)] p-4"><p className="text-sm text-[var(--color-danger)]">{error}</p><Button size="compact" variant="outline" onClick={() => setRevision((value) => value + 1)}>Try again</Button></Card>;
  if (!data) return <div role="status" className="flex items-center gap-2 text-sm text-themed-muted"><RippleLoader variant="inline" label="Loading account" /></div>;
  const { account, canResetPassword } = data;
  const who = account.name || account.email;

  return <div className="min-w-0 space-y-3">
    <Card className="min-w-0 space-y-3 p-4">
      <div><h3 className="text-sm font-semibold text-themed">Account</h3><p className="text-xs text-themed-muted">Everything Ripple stores about this sign-in.</p></div>
      <dl className="grid gap-2 sm:grid-cols-2">
        <Field label="Name">{account.name || "—"}</Field>
        <Field label="Email"><span className="block break-all">{account.email}</span><span className={`block text-xs ${account.emailVerified ? "text-themed-muted" : "text-[var(--color-warning)]"}`}>{account.emailVerified ? "Verified" : "Not verified"}</span></Field>
        <Field label="Editor status">{account.editor ? `${stateLabel[account.editor.state]} · ${account.editor.globalScope ? "Global" : "Org only"}` : "Not an editor"}</Field>
        <Field label="Account type">{account.accountRole.charAt(0) + account.accountRole.slice(1).toLowerCase()}{account.adminRole !== "USER" ? ` · ${account.adminRole.toLowerCase()}` : account.adminGrantCount ? " · scoped admin" : ""}</Field>
        <Field label="Account created">{day(account.createdAt)}</Field>
        <Field label="Applied · approved">{account.editor ? `${day(account.editor.appliedAt)} · ${day(account.editor.approvedAt)}` : "—"}</Field>
        <Field label="Last sign-in">{moment(account.lastSignInAt)}{account.trustedDeviceCount > 0 && <span className="text-xs text-themed-muted"> · {account.trustedDeviceCount} {account.trustedDeviceCount === 1 ? "device" : "devices"}</span>}</Field>
        <Field label="Discord">{account.discord ? `Linked ${day(account.discord.linkedAt)}` : "Not linked"}</Field>
        <Field label="Payout">{account.payout ? `${account.payout.method === "PAYPAL" ? "PayPal" : account.payout.method} · ${account.payout.emailMasked}` : "Not set"}</Field>
        <Field label="Tax form">{account.taxForm ? `${account.taxForm.formType} · ${account.taxForm.status.toLowerCase()}` : "None on file"}</Field>
        {(account.country || account.locale) && <Field label="Country · language">{[account.country, account.locale].filter(Boolean).join(" · ")}</Field>}
        <Field label="User ID" wide={!(account.country || account.locale)}><span className="flex min-w-0 items-center justify-between gap-2"><code className="min-w-0 break-all font-mono text-xs">{account.id}</code><CopyButton value={account.id} label="Copy user ID" /></span></Field>
      </dl>
    </Card>

    <Card className="min-w-0 space-y-3 p-4">
      <div><h3 className="text-sm font-semibold text-themed">Sign-in and password</h3><p className="text-xs text-themed-muted">Passwords are encrypted one way. Nobody can read them, including admins. Reset to issue a new one.</p></div>
      <dl className="grid gap-2 sm:grid-cols-2">
        <Field label="Password">{account.passwordSet ? "Set" : "Not set"}</Field>
        <Field label="Sign-in methods">{signInMethods(account)}</Field>
        <Field label="Sessions last revoked">{moment(account.sessionsRevokedAt, "Never")}</Field>
        <Field label="Reset code">{account.resetLockedUntil ? `Locked until ${moment(account.resetLockedUntil)}` : account.resetCodePending ? "Emailed, not used yet" : "None pending"}</Field>
      </dl>

      {temporaryPassword && <ShownOnceCredentials
        title={`Temporary password for ${who}`}
        email={account.email}
        password={temporaryPassword}
        passwordLabel="Temporary password"
        onHide={() => setTemporaryPassword(null)}
      />}

      {emailedTo && <p role="status" className="text-xs text-themed">A reset code was emailed to {emailedTo}. It works for 15 minutes.</p>}
      {actionError && <p role="alert" className="text-xs text-[var(--color-danger)]">{actionError}</p>}

      {!canResetPassword ? <p className="text-xs text-themed-muted">Only a full admin can reset passwords.</p>
        : account.adminRole !== "USER" || account.adminGrantCount > 0 ? <p className="text-xs text-themed-muted">Admin passwords cannot be reset here.</p>
        : !account.editor ? null
        : confirming ? <div className="space-y-2 rounded-md border border-[var(--color-danger)] p-3">
          <p className="text-sm text-themed">Replace {who}&apos;s password? This signs them out on every device.</p>
          <div className="flex flex-wrap gap-2">
            <Button size="compact" variant="destructive" loading={busy === "temporary"} disabled={busy !== null} onClick={() => run("temporary")}>Set temporary password</Button>
            <Button size="compact" variant="outline" disabled={busy !== null} onClick={() => setConfirming(false)}>Cancel</Button>
          </div>
        </div>
        : <div className="flex flex-wrap gap-2">
          <Button size="compact" variant="outline" disabled={busy !== null} onClick={() => { setConfirming(true); setActionError(null); }}>Reset password</Button>
          <Button size="compact" variant="outline" loading={busy === "email"} disabled={busy !== null || !account.emailVerified} onClick={() => run("email")}>Email a reset code</Button>
        </div>}
      {canResetPassword && account.editor && !account.emailVerified && <p className="text-xs text-[var(--color-warning)]">Email is not verified, so this editor cannot sign in with a password until it is.</p>}
    </Card>
  </div>;
}
