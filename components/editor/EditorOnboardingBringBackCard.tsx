"use client";

/**
 * The "Bring onboarding back" section of the editor settings page
 * (app/editor/settings/page.tsx).
 *
 * Owner, 2026-08-29: *"After the editor completes the onboarding they should be
 * able to dismiss the page and it should disappear"*. A dismissal that cannot
 * be undone is a one-way door on a page that reports LIVE setup state, which is
 * a support ticket — so the undo lives here, exactly as the creator's does
 * (components/settings/CreatorSettingsSections.tsx → "Bring back").
 *
 * ⚠️ IT CANNOT LIVE ON /editor/onboarding. That page redirects a dismissed
 * editor away before it renders; the page IS the thing being removed.
 *
 * ⚠️ RENDERED ONLY ONCE IT HAS ACTUALLY BEEN PUT AWAY. A "bring it back" button
 * for something that never went away is noise. Loading, a failed read and a
 * not-dismissed editor all render NOTHING.
 *
 * ⛔ IT CLEARS A DISPLAY STAMP AND NOTHING ELSE. `PATCH /api/editor/onboarding`
 * writes one nullable timestamp; the Discord / PayPal / tax steps stay live
 * predicates, so bringing the page back shows where the editor actually stands
 * rather than a list frozen when they dismissed it.
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Map as MapIcon } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import { notifyOnboardingDisplayChanged } from "@/lib/onboarding/display-sync";

export function EditorOnboardingBringBackCard() {
  const t = useEditorT("workspace");
  const router = useRouter();
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/editor/onboarding", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { display?: { dismissed?: boolean } } | null) => {
        if (active && d?.display?.dismissed === true) setDismissed(true);
      })
      .catch(() => {
        // A failed read renders nothing, which is the same as "not dismissed".
      });
    return () => {
      active = false;
    };
  }, []);

  const bringBack = useCallback(async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/editor/onboarding", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dismissed: false }),
      });
      if (res.ok) {
        // The nav row comes BACK without a reload — same one-way announcement
        // the dismissal uses, and only on an accepted write.
        notifyOnboardingDisplayChanged();
        router.push("/editor/onboarding");
        return;
      }
    } catch {
      // fall through — the button re-enables
    }
    setBusy(false);
  }, [router]);

  if (!dismissed) return null;

  return (
    <Card className="p-4" data-testid="editor-onboarding-bring-back">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-caption text-themed">{t("onboarding.title")}</h2>
          <p className="mt-0.5 text-body-sm text-themed-muted">
            {t("onboarding.bringBack.body")}
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          className="shrink-0"
          isLoading={busy}
          onClick={() => void bringBack()}
        >
          <MapIcon className="me-2 h-4 w-4 shrink-0" aria-hidden="true" />
          {t("onboarding.bringBack.action")}
        </Button>
      </div>
    </Card>
  );
}
