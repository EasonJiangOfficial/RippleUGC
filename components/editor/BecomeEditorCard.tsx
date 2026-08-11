"use client";

/**
 * The self-serve editor application card — owner, 2026-08-11: *"they should be
 * able to just sign up to Ripple and then start editing… then I manually
 * approve them."*
 *
 * PURELY PRESENTATIONAL, and split out of app/become-editor/page.tsx for one
 * reason: three of its four states only exist behind a session and a database
 * row, so the only way to SEE them is to render the card from props. The page
 * owns the session, the fetch and the POST; this owns the pixels. Both the page
 * and the visual harness (e2e/visual/harness-components) render THIS component,
 * never a copy — a harness that copied the markup would prove the copy renders.
 *
 * ⚠️ "REVOKED" MUST NEVER READ AS "PENDING". They come from different columns
 * (`EditorProfile.active` vs `approvedAt`), and telling someone whose access was
 * withdrawn that their application is under review is a lie the product would
 * tell on every visit.
 */
import Link from "next/link";
import { AlertCircle, Ban, CheckCircle2, Clock, Scissors } from "lucide-react";
import { AuthCard } from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";

/** Mirrors `EditorApplicationState` in app/api/become-editor/route.ts. */
export type ApplicationState = "none" | "pending" | "approved" | "revoked";

export const BECOME_EDITOR_HEADINGS: Record<ApplicationState, string> = {
  none: "Edit for Ripple",
  pending: "Application received",
  approved: "You are a Ripple editor",
  revoked: "Editor access is off",
};

export function BecomeEditorCard({
  state,
  working = false,
  error = "",
  onApply,
}: {
  state: ApplicationState;
  working?: boolean;
  error?: string;
  onApply?: () => void;
}) {
  return (
    <>
      <div className="mb-5 text-center">
        <div className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]">
          <Scissors size={20} className="text-[var(--color-primary)]" />
        </div>
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          {BECOME_EDITOR_HEADINGS[state]}
        </h1>
      </div>

      <AuthCard>
        {error && (
          <div
            role="alert"
            className="mb-4 flex items-center gap-2 rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] p-2.5 text-sm text-[var(--color-danger)]"
          >
            <AlertCircle size={16} className="shrink-0" />
            <p>{error}</p>
          </div>
        )}

        {state === "none" && (
          <div className="space-y-4" data-testid="become-editor-apply">
            <p className="text-sm text-themed-muted">
              Editors on Ripple take editing jobs from creators across the whole
              platform. Apply here and we review it by hand, usually within a
              day. You can join a specific brand or community later, on top of
              the general pool.
            </p>
            <Button
              type="button"
              variant="primary"
              className="h-11 w-full text-sm"
              isLoading={working}
              onClick={onApply}
            >
              Apply to edit on Ripple
            </Button>
          </div>
        )}

        {state === "pending" && (
          <div className="space-y-4" data-testid="become-editor-pending">
            <div className="flex items-start gap-2 text-sm text-themed">
              <Clock
                size={18}
                className="mt-0.5 shrink-0 text-[var(--color-warning)]"
              />
              <p>
                We have your application. Every editor is approved by hand, so
                this takes a little time. You will get access to the editor
                workspace as soon as it goes through.
              </p>
            </div>
            <Link
              href="/dashboard"
              className="glass-button-primary inline-flex h-11 w-full items-center justify-center text-body-sm font-semibold"
            >
              Back to your dashboard
            </Link>
          </div>
        )}

        {state === "approved" && (
          <div className="space-y-4" data-testid="become-editor-approved">
            <div className="flex items-start gap-2 text-sm text-themed">
              <CheckCircle2
                size={18}
                className="mt-0.5 shrink-0 text-[var(--color-success)]"
              />
              <p>
                You are approved and in the general Ripple pool. Open the
                marketplace to claim your first job.
              </p>
            </div>
            <Link
              href="/editor/marketplace"
              className="glass-button-primary inline-flex h-11 w-full items-center justify-center text-body-sm font-semibold"
            >
              Go to the editor marketplace
            </Link>
          </div>
        )}

        {/*
          ⚠️ DELIBERATELY *NOT* WARNING-AMBER. Pending uses amber, and a revoked
          card in the same colour with the same icon family was mistakable for it
          on screen — the exact confusion the two-column state model exists to
          prevent. Dim/neutral matches the admin tab's own "Revoked" chip, so the
          two surfaces describing the same row agree.
        */}
        {state === "revoked" && (
          <div className="space-y-4" data-testid="become-editor-revoked">
            <div className="flex items-start gap-2 text-sm text-themed">
              <Ban size={18} className="mt-0.5 shrink-0 text-themed-dim" />
              <p>
                Editor access on this account is switched off. If you think that
                is a mistake, reply to any Ripple email and we will take a look.
              </p>
            </div>
            <Link
              href="/dashboard"
              className="glass-button-primary inline-flex h-11 w-full items-center justify-center text-body-sm font-semibold"
            >
              Back to your dashboard
            </Link>
          </div>
        )}
      </AuthCard>
    </>
  );
}
