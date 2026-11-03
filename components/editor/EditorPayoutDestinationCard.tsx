"use client";

/**
 * components/editor/EditorPayoutDestinationCard.tsx — "Where you get paid":
 * the editor's PayPal destination card.
 *
 * Extracted verbatim from `EditorEarningsView.tsx` (v2/editor-discord-join) so
 * the editor ONBOARDING roadmap (`EditorOnboardingView.tsx`) can embed the
 * SAME control rather than rebuild it — owner: "do not rebuild the PayPal
 * card". No markup or behaviour changed by the move; `EditorEarningsView.tsx`
 * now imports this instead of defining the form + local state inline.
 *
 * Owner, 2026-08-09, verbatim: *"have them input their paypal email though"*.
 *
 * ═══ THE ADDRESS IS SHOWN MASKED, INCLUDING TO ITS OWNER ═══════════════════
 * The server only ever returns `ed****@example.com` (the ciphertext is not
 * even selected). The domain survives so an editor can tell WHICH of their
 * addresses is on file — the thing they actually need to check — without the
 * full address sitting in a screenshot, a screen-share, or a support thread.
 */
import { useState } from "react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { SelectField } from "@/components/ui/SelectField";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

export function EditorPayoutDestinationCard({
  masked,
  payoutMethod = "PAYPAL",
  onChanged,
  onBanner,
}: {
  /** `summary.paypalEmailMasked` — MASKED, never the real address. */
  masked: string | null;
  payoutMethod?: "PAYPAL" | "WISE";
  onChanged: () => Promise<void>;
  onBanner: (message: string) => void;
}) {
  const t = useEditorT("earnings");
  const [selectedMethod, setSelectedMethod] = useState(payoutMethod);
  const [editing, setEditing] = useState(false);
  const [emailInput, setEmailInput] = useState("");
  const [saving, setSaving] = useState(false);

  async function saveDestination(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/editor/payout-account", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ payoutMethod: selectedMethod, payoutEmail: emailInput.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // ⚠️ `Error: ` IS THE COLOUR MARKER, NOT COPY — EditorEarningsView
        // paints the banner by `startsWith("Error")`, and what follows is the
        // server's own English sentence. Only the fallback is translated.
        onBanner(`Error: ${data.error ?? t("payout.error.saveFailed")}`);
        return;
      }
      onBanner(
        t("payout.banner.saved", { masked: data.paypalEmailMasked }),
      );
      setEditing(false);
      setEmailInput("");
      await onChanged();
    } catch {
      onBanner(`Error: ${t("payout.error.network")}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="p-5 space-y-3">
      <h2 className="text-lg font-semibold text-themed">{t("payout.title")}</h2>
      {masked && !editing ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-1.5 text-sm text-themed">
            {payoutMethod === "WISE" ? "Wise" : "PayPal"} · <span>{masked}</span>
          </span>
          <button
            type="button"
            onClick={() => {
              setSelectedMethod(payoutMethod);
              setEditing(true);
              setEmailInput("");
            }}
            className="rounded-lg border border-themed px-3 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:text-themed"
          >
            {t("payout.change")}
          </button>
        </div>
      ) : (
        <form onSubmit={saveDestination} className="flex flex-wrap items-end gap-3">
          <div className="w-full">
            <label htmlFor="editor-payout-method" className="mb-1 block text-xs font-medium text-themed-muted">{t("payout.method.label")}</label>
            <SelectField
              id="editor-payout-method"
              value={selectedMethod}
              disabled={saving}
              onValueChange={(v) => setSelectedMethod(v as "PAYPAL" | "WISE")}
              // The form's h-10 / 14px email input and buttons.
              className="h-10 text-sm"
              options={[
                // i18n-exempt: PayPal is the provider brand name.
                { value: "PAYPAL", label: "PayPal" },
                // i18n-exempt: Wise is the provider brand name.
                { value: "WISE", label: "Wise" },
              ]}
            />
          </div>
          <div className="w-full min-w-0 basis-full">
            <label
              htmlFor="editor-paypal-email"
              className="mb-1 block text-xs font-medium text-themed-muted"
            >
              {t("payout.email.label", { method: selectedMethod === "WISE" ? "Wise" : "PayPal" })}
            </label>
            <input
              id="editor-paypal-email"
              type="email"
              // An email address is LTR in every language — see the note on
              // the portfolio URL field in EditorApplicationForm.tsx.
              dir="ltr"
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              // A translated example would show an address nobody can type,
              // and "example.com" is reserved for exactly this in every
              // language.
              // i18n-exempt: a sample ADDRESS, not copy.
              placeholder="you@example.com"
              required
              disabled={saving}
              className="h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-sm text-themed"
            />
          </div>
          <button
            type="submit"
            disabled={saving || !emailInput.trim()}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg glass-button-primary px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving && (
              <RippleLoader
                variant="inline"
                hideLabel
                color="current"
                label={t("payout.saving")}
                size={14}
              />
            )}
            {t("payout.save")}
          </button>
          {masked && (
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="h-10 rounded-lg border border-themed px-3 text-sm font-medium text-themed-muted"
            >
              {t("payout.cancel")}
            </button>
          )}
        </form>
      )}
      <p className="text-xs text-themed-dim">
        {/* ⚠️ BOTH FACTS SURVIVED THE 2026-08-27 TRIM, and they have to: the
            mask explains why you never see the whole address (including your
            own), and the typo warning is the only thing standing between an
            editor and paying a stranger. Only the "make sure it is the one you
            actually use" restatement went. */}
        {t("payout.maskNote")}
      </p>
    </Card>
  );
}
