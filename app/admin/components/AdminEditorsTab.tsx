"use client";

/**
 * AdminEditorsTab — the admin UI for `/api/admin/editors`, and since 2026-08-11
 * THE OWNER'S MANUAL APPROVAL QUEUE.
 *
 * Owner, verbatim: *"they can sign up and then I manually approve them."* So the
 * list now carries three states, not two:
 *
 *   Waiting for approval — applied at /become-editor. Can claim NOTHING. Sorted
 *                          to the TOP, because it is the only row that needs a
 *                          decision. Approve, or Decline (a soft revoke).
 *   Active               — approved. In the general Ripple pool.
 *   Revoked              — was let in, then switched off.
 *
 * ⚠️ "Waiting" AND "Revoked" ARE NOT THE SAME ROW WEARING DIFFERENT COPY. They
 * come from different columns (`approvedAt` vs `active`) precisely so a declined
 * applicant never reappears in the queue as a new application.
 *
 * ═══ THE ANSWERS ARE ON THIS SCREEN (owner, 2026-08-15) ════════════════════
 * *"for the application there should be questions"*. Half of that is the form;
 * the other half is HERE, because an Approve button next to a name and an email
 * is a decision made with no information. Every pending row opens its
 * application BY DEFAULT — portfolio links clickable, `target="_blank"` +
 * `rel="noopener noreferrer"` (they are URLs a stranger typed) — and the row
 * itself carries the first link and the weekly capacity so the queue is
 * scannable before anything is expanded.
 *
 * An admin can still add an editor directly by the EMAIL on an account that
 * already exists — nobody has a raw User.id memorized, so the route resolves
 * email → userId server-side. Scope (brand-only vs global) is togglable per row
 * AFTER approval; global is the default now ("Don't limit them"), so unticking
 * it is the deliberate act.
 *
 * Also renders the Earnings section (owner decision 2026-08-03 — "build the
 * payout wiring"): the admin-triggered caller for `sendEditorPayout`
 * (`/api/admin/editor-earnings`), which stays a guaranteed no-op refusal
 * while `EDITOR_PAYOUT_ENABLED` is off. Lives in this tab rather than a new
 * one — it is entirely about editors, the same admin population manages both.
 */
import { Fragment, useState, useEffect, useCallback } from "react";
import { motion } from "framer-motion";
import {
  Film,
  UserPlus,
  Globe,
  Building2,
  Ban,
  RotateCcw,
  Wallet,
  Send,
  HandCoins,
  Check,
  FileText,
  Eye,
  EyeOff,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Gauge,
  ClipboardList,
  Flag,
} from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { SelectField } from "@/components/ui/SelectField";
import { EditorApplicationSummary } from "@/components/editor/EditorApplicationSummary";
import { isHttpUrl, type EditorApplicationAnswers } from "@/lib/editor/application";
// PURE (no Prisma, no server-only imports) — safe in a client bundle. The ONE
// place credits meet dollars: owner 2026-08-08, "One credit is $1 USD".
import { formatCredits } from "@/lib/credits/cash-value";
import { AdminSegmented, AdminToggle } from "./AdminPrimitives";
import AdminEditJobQueue from "./AdminEditJobQueue";
import AdminEditEscalationQueue from "./AdminEditEscalationQueue";
import { EscalationInbox } from "@/components/editor/EscalationInbox";
import { AdminPersonSheet } from "./AdminPersonSheet";
import { ShownOnceCredentials } from "./AdminEditorAccountPanel";

interface EditorRow {
  id: string;
  userId: string;
  globalScope: boolean;
  active: boolean;
  /** NULL ⇒ a self-serve applicant waiting on the owner's manual approval. */
  approvedAt: string | null;
  grantedAt: string;
  /**
   * THE ANSWERS (owner, 2026-08-15). Null ⇒ an editor an admin added directly,
   * who never filled a form in. Rendered by the shared
   * `EditorApplicationSummary`, the same component the applicant reads back on
   * /become-editor — two renderers would drift, and the day they drifted the
   * applicant would be looking at a different application from the one being
   * judged.
   */
  applicationAnswers: EditorApplicationAnswers | null;
  /**
   * ⚠️ THE SECOND COLUMN THE SAME BLOB LIVES IN. `applyToBecomeEditor` — the
   * live /become-editor door — writes `EditorProfile.answers`; the older admin
   * path wrote `applicationAnswers`. Both are the same validated shape
   * (lib/editor/application.ts). Reading only one meant a real applicant's
   * answers rendered as "added directly, never filled a form in". Use
   * `applicationOf(row)`, never either field on its own.
   */
  answers?: EditorApplicationAnswers | null;
  /** Promoted out of the blob so the ROW can draw itself without parsing JSON. */
  portfolioUrl: string | null;
  weeklyVideoCapacity: number | null;
  user: { name: string | null; email: string };
  /**
   * HAND-BACKS over the server's fixed release window. Optional only so an
   * older cached payload still types — absent is rendered as "—", never as 0,
   * because "we have no figure" and "they have never handed one back" are
   * different facts about a person's record.
   *
   * `alertOpen` is the OWNER'S ALERT, surfaced on the row it is about: it is
   * true when the release alert for this editor is currently open, and it is
   * decided server-side (lib/alerts/editor-releases.ts) so this table cannot
   * disagree with the alert that actually fired.
   */
  releaseStats?: {
    releases: number;
    completions: number;
    /** releases + completions. ZERO ⇒ no rate exists, not a rate of 0%. */
    decided: number;
    ratePct: number;
    windowDays: number;
    alertOpen: boolean;
  } | null;
}

/**
 * THE THREE STATES, DERIVED IN ONE PLACE.
 *
 * ⚠️ `revoked` IS CHECKED BEFORE `pending`. A revoked editor also has no
 * approval to show if they were never approved, and showing a withdrawn account
 * as "Waiting for approval" would put it back in the owner's decision queue as
 * though it were a new applicant.
 */
type EditorRowState = "pending" | "revoked" | "active";

export function editorRowState(row: {
  active: boolean;
  approvedAt: string | null;
}): EditorRowState {
  if (!row.active) return "revoked";
  if (!row.approvedAt) return "pending";
  return "active";
}

/** The application blob, from whichever of the two columns holds it. */
function applicationOf(row: {
  applicationAnswers: EditorApplicationAnswers | null;
  answers?: EditorApplicationAnswers | null;
}): EditorApplicationAnswers | null {
  return row.applicationAnswers ?? row.answers ?? null;
}

type EditorsView = "editors" | "jobs" | "escalations";

export default function AdminEditorsTab({ initialView = "editors", canViewJobs = true }: {
  initialView?: EditorsView;
  canViewJobs?: boolean;
} = {}) {
  const [view, setView] = useState<EditorsView>(initialView);
  const [profilePerson, setProfilePerson] = useState<{ id: string; name: string | null; email: string } | null>(null);
  const [editors, setEditors] = useState<EditorRow[] | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  // Defaults ON — owner, 2026-08-11: *"All the editors on the platform should be
  // already included in general for Ripple… Don't limit them."* Unticking it is
  // now the deliberate act, not ticking it.
  const [globalScope, setGlobalScope] = useState(true);
  // Owner-created editor accounts. A password turns "Add editor" from a GRANT
  // on an existing account into a CREATE — see handleAdd.
  const [newName, setNewName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  // A masked field with no reveal let an admin hand over a typo (2026-09-28).
  const [showNewPassword, setShowNewPassword] = useState(false);
  // The login a CREATE just minted, shown ONCE so the admin hands over exactly
  // what was saved. Component state only: gone on reload or Hide.
  const [createdLogin, setCreatedLogin] = useState<{ email: string; password: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  /**
   * Which rows have their application open.
   *
   * ⚠️ EVERY PENDING APPLICATION OPENS BY DEFAULT. This queue's whole failure
   * mode is deciding without reading, and material behind a click is material
   * that does not get read. The rows that need no decision (active, revoked)
   * stay shut so the table is still scannable.
   */
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());
  /**
   * The hand-back window, IN DAYS, straight off the payload. `null` until the
   * first response lands — the column header says "Handed back" with no window
   * rather than naming one this page invented.
   */
  const [releaseWindowDays, setReleaseWindowDays] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/editors");
      if (res.ok) {
        const data = await res.json();
        const rows = (data.editors ?? []) as EditorRow[];
        setEditors(rows);
        if (typeof data.releaseWindowDays === "number") {
          setReleaseWindowDays(data.releaseWindowDays);
        }
        setOpenIds(
          new Set(
            rows
              .filter((r) => editorRowState(r) === "pending" && applicationOf(r))
              .map((r) => r.id),
          ),
        );
      }
    } catch {
      // ignore — leaves the previous list (or the loading state) in place
    }
  }, []);

  function toggleApplication(id: string) {
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  useEffect(() => {
    void load();
  }, [load]);

  function showBanner(message: string) {
    setBanner(message);
    setTimeout(() => setBanner(null), 6000);
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || submitting) return;
    /**
     * ONE FORM, TWO ACTS, AND THE PASSWORD IS WHAT PICKS. Blank password ⇒
     * `GRANT`: an account already exists and gains editor status. Password
     * filled ⇒ `CREATE`: Ripple hired this editor directly, so the owner sets
     * their email and password here instead of making them apply at
     * /become-editor and wait for their own approval.
     *
     * ⛔ The password is sent once and never held anywhere else: not in a
     * banner, not in the URL. The form field is cleared the moment the call
     * returns; the only copy left is the shown-once handover panel.
     */
    const creating = newPassword.length > 0;
    if (creating && newPassword.length < 8) {
      showBanner("Error: Password must be at least 8 characters");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/admin/editors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // A body with no decision is a 400 at the route on purpose, so nobody
        // mints a seat by forgetting a field.
        body: JSON.stringify(
          creating
            ? {
                email: trimmed,
                decision: "CREATE",
                globalScope,
                password: newPassword,
                ...(newName.trim() ? { name: newName.trim() } : {}),
              }
            : { email: trimmed, decision: "GRANT", globalScope },
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showBanner(`Error: ${data.error ?? "Failed to add editor"}`);
        return;
      }
      showBanner(
        creating
          ? `Created ${trimmed} and made them an editor${globalScope ? " (global)" : ""}. They can sign in now.`
          : `${trimmed} is now an editor${globalScope ? " (global)" : ""}`,
      );
      setCreatedLogin(creating ? { email: trimmed.toLowerCase(), password: newPassword } : null);
      setEmail("");
      setNewName("");
      setNewPassword("");
      setShowNewPassword(false);
      setGlobalScope(true);
      await load();
    } catch {
      showBanner("Network error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSetScope(row: EditorRow, nextGlobal: boolean) {
    setBusyId(row.id);
    try {
      const res = await fetch("/api/admin/editors", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: row.userId, globalScope: nextGlobal }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showBanner(`Error: ${data.error ?? "Failed to update scope"}`);
        return;
      }
      setEditors((prev) =>
        prev
          ? prev.map((r) => (r.id === row.id ? { ...r, globalScope: nextGlobal } : r))
          : prev,
      );
    } catch {
      showBanner("Network error");
    } finally {
      setBusyId(null);
    }
  }

  async function handleRevoke(row: EditorRow) {
    const declining = editorRowState(row) === "pending";
    if (
      !confirm(
        declining
          ? `Decline ${row.user.email}'s editor application?`
          : `Revoke editor status for ${row.user.email}?`,
      )
    )
      return;
    setBusyId(row.id);
    try {
      const res = await fetch("/api/admin/editors", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: row.userId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showBanner(`Error: ${data.error ?? "Failed to revoke"}`);
        return;
      }
      setEditors((prev) =>
        prev ? prev.map((r) => (r.id === row.id ? { ...r, active: false } : r)) : prev,
      );
    } catch {
      showBanner("Network error");
    } finally {
      setBusyId(null);
    }
  }

  async function handleReactivate(row: EditorRow) {
    setBusyId(row.id);
    try {
      const res = await fetch("/api/admin/editors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: row.userId,
          decision: "GRANT",
          globalScope: row.globalScope,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showBanner(`Error: ${data.error ?? "Failed to reactivate"}`);
        return;
      }
      setEditors((prev) =>
        prev ? prev.map((r) => (r.id === row.id ? { ...r, active: true } : r)) : prev,
      );
    } catch {
      showBanner("Network error");
    } finally {
      setBusyId(null);
    }
  }

  /**
   * APPROVE A SELF-SERVE APPLICANT.
   *
   * ⚠️ `decision: "APPROVE"`, NOT THE `GRANT` THE ADD FORM SENDS, AND THE
   * DIFFERENCE IS AN EMAIL. Approving an APPLICATION runs
   * `reviewEditorApplication`, which stamps `status`, `approvedAt` and `active`
   * in one write, mints the platform seat, AND enqueues the
   * "your application is approved" email that /become-editor promises. A GRANT
   * is an admin adding somebody who never applied — same access, no application
   * to review and no such email to send.
   *
   * This button used to POST `{ userId, source: "EDITOR_SIGNUP_APPROVAL" }`,
   * a body the route rejects with a 400, so nobody could be approved at all and
   * the promised email had no reachable sender.
   */
  async function handleApprove(row: EditorRow) {
    setBusyId(row.id);
    try {
      const res = await fetch("/api/admin/editors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: row.userId,
          decision: "APPROVE",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showBanner(`Error: ${data.error ?? "Failed to approve"}`);
        return;
      }
      showBanner(`${row.user.email} is approved and can claim jobs now.`);
      // Reload rather than patching locally: approval also flips scope and the
      // row moves out of the pending block at the top of the list.
      await load();
    } catch {
      showBanner("Network error");
    } finally {
      setBusyId(null);
    }
  }

  const pendingCount = (editors ?? []).filter(
    (r) => editorRowState(r) === "pending",
  ).length;
  // The owner's alert surface on this page: how many editors are handing jobs
  // back often enough that the alert is currently OPEN. Counted off the same
  // server-decided flag the row badge reads, so the two can never disagree.
  const releaseAlertCount = (editors ?? []).filter(
    (r) => r.releaseStats?.alertOpen,
  ).length;
  // e.g. " (30d)". Empty until the payload says — never a literal.
  const releaseWindowLabel =
    releaseWindowDays == null ? "" : ` (${releaseWindowDays}d)`;

  return (
    <motion.div
      key="editors"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      className="space-y-6"
    >
      {banner && (
        <div
          role="alert"
          className={`px-4 py-3 rounded-xl text-sm font-medium ${
            banner.startsWith("Error") ? "bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] text-[var(--color-danger)]" : "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]"
          }`}
        >
          {banner}
        </div>
      )}

      <AdminSegmented
        options={[
          { value: "editors", label: "Editors", icon: Film },
          ...(canViewJobs ? [{ value: "jobs" as const, label: "Jobs", icon: ClipboardList }] : []),
          { value: "escalations", label: "Escalations", icon: Flag },
        ]}
        value={view}
        onChange={setView}
        ariaLabel="Editor admin sections"
      />

      {view === "jobs" && canViewJobs ? (
        <AdminEditJobQueue />
      ) : view === "escalations" ? (
        /**
         * TWO ESCALATION LANES, ONE SECTION — different tables, same triage.
         *
         *   EscalationInbox (variant="admin") reads `EditorEscalation` via
         *   GET /api/admin/edit-escalations. worker/edit-deadline-sweep.ts
         *   writes those rows every 10 minutes (CLAIM_TIMEOUT /
         *   DELIVERY_TIMEOUT / EDITOR_BLOCKED / CREATOR_REPORTED) and
         *   `status` is a STORED column, so a row leaves the list only when a
         *   human presses a button here. Until this mount the component was
         *   321 lines rendered on no page at all: the worker wrote rows every
         *   ten minutes into a queue nobody could open.
         *
         *   AdminEditEscalationQueue reads `EditRequestIssue` EDITOR_ESCALATION
         *   rows via GET /api/admin/edit-request-escalations.
         *
         * Both routes are already gated on `page:editors` — the same grant that
         * shows this tab — so mounting here needs no new route and no new grant.
         */
        <div className="space-y-6">
          <EscalationInbox variant="admin" />
          <AdminEditEscalationQueue />
        </div>
      ) : (
      <>
      <Card className="p-5 space-y-4">
        <h2 className="text-lg font-semibold text-themed flex items-center gap-2">
          <Film className="w-5 h-5 text-[var(--color-primary)]" />
          Add an editor
        </h2>
        <p className="text-sm text-themed-muted -mt-2">
          Leave the password blank to grant marketplace-editor status to an
          EXISTING account by email. Set a password to CREATE the account here,
          for an editor Ripple hired directly: they sign in at{" "}
          <code>/login</code> with that email and password straight away, with
          no application and no approval to wait for.
        </p>
        <p className="text-sm text-themed-muted -mt-2">
          Editors can also apply themselves at <code>/become-editor</code>.
          Those arrive below as <strong>Waiting for approval</strong> and can
          claim nothing until you approve them.
        </p>
        <form onSubmit={handleAdd} className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[220px]">
            <label htmlFor="editor-email" className="mb-1 block text-xs font-medium text-themed-muted">
              Account email
            </label>
            <input
              id="editor-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="editor@example.com"
              required
              className="h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-sm text-themed"
            />
          </div>
          <div className="flex-1 min-w-[180px]">
            <label htmlFor="editor-name" className="mb-1 block text-xs font-medium text-themed-muted">
              Name <span className="font-normal">(new account)</span>
            </label>
            <input
              id="editor-name"
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Optional"
              autoComplete="off"
              className="h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-sm text-themed"
            />
          </div>
          <div className="flex-1 min-w-[180px]">
            <label htmlFor="editor-password" className="mb-1 block text-xs font-medium text-themed-muted">
              Password <span className="font-normal">(creates the account)</span>
            </label>
            <div className="relative">
              <input
                id="editor-password"
                type={showNewPassword ? "text" : "password"}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Blank = existing account"
                minLength={8}
                autoComplete="new-password"
                spellCheck={false}
                className="h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] pl-3 pr-10 text-sm text-themed"
              />
              <button
                type="button"
                onClick={() => setShowNewPassword((shown) => !shown)}
                aria-label={showNewPassword ? "Hide password" : "Show password"}
                aria-pressed={showNewPassword}
                aria-controls="editor-password"
                className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-lg text-themed-muted hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
              >
                {showNewPassword ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
              </button>
            </div>
          </div>
          <AdminToggle
            checked={globalScope}
            onChange={setGlobalScope}
            label="Global"
            description="Edits for every brand, not just one"
          />
          <button
            type="submit"
            disabled={submitting || !email.trim()}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg glass-button-primary px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? (
              <RippleLoader variant="inline" hideLabel color="current" label="Adding" size={14} />
            ) : (
              <UserPlus className="h-4 w-4" aria-hidden />
            )}
            {newPassword ? "Create editor" : "Add editor"}
          </button>
        </form>
        {createdLogin && (
          <ShownOnceCredentials
            title={`Login details for ${createdLogin.email}`}
            email={createdLogin.email}
            password={createdLogin.password}
            passwordLabel="Password"
            onHide={() => setCreatedLogin(null)}
          />
        )}
      </Card>

      <Card className="p-5">
        <h2 className="mb-4 text-lg font-semibold text-themed flex items-center gap-2">
          Editors
          {pendingCount > 0 && (
            <span
              data-testid="editors-pending-count"
              className="rounded-full bg-[color-mix(in_srgb,var(--color-warning)_18%,transparent)] px-2 py-0.5 text-xs font-semibold text-[var(--color-warning)]"
            >
              {pendingCount} waiting for approval
            </span>
          )}
          {releaseAlertCount > 0 && (
            <span
              data-testid="editors-release-alert-count"
              className="rounded-full bg-[color-mix(in_srgb,var(--color-warning)_18%,transparent)] px-2 py-0.5 text-xs font-semibold text-[var(--color-warning)]"
            >
              {releaseAlertCount} with a high hand-back rate
            </span>
          )}
        </h2>
        {editors === null ? (
          <div className="flex justify-center py-10">
            <RippleLoader variant="inline" label="Loading editors" size={20} />
          </div>
        ) : editors.length === 0 ? (
          <p className="py-6 text-center text-sm text-themed-muted">No editors yet.</p>
        ) : (
          <div
            className="overflow-x-auto"
            /* macOS draws no scrollbar at rest, so the table has to SAY it
               scrolls. Two right-edge layers: a `local` cover that scrolls
               WITH the content, over a `scroll` cue pinned to the visible
               edge. They only line up when there is nothing left to scroll —
               so the cue hides itself at the end of the scroll AND when the
               table already fits. No JS, no media query, nothing to keep in
               sync. Replace with the shared `.scroll-cue-x` utility once
               U08 lands it in globals.css.

               The cover is OPAQUE, not a mirrored fade: two gradients of the
               same shape leave a residue (cue × (1 − cover) peaks mid-band),
               which rendered as a grey smudge over the ACTIONS column at
               1280/1440 where nothing scrolls at all. A flat band of the card
               colour over the card colour is invisible — and it is a
               BACKGROUND, so the buttons still paint on top of it. */
            style={{
              backgroundImage:
                "linear-gradient(var(--surface), var(--surface)), linear-gradient(to left, var(--hairline), transparent)",
              backgroundSize: "28px 100%",
              backgroundPosition: "right",
              backgroundRepeat: "no-repeat",
              backgroundAttachment: "local, scroll",
            }}
          >
            {/* `w-full` alone gave `overflow-x-auto` nothing to scroll: the
                table can never exceed its container, so a narrow card was
                resolved by CRUSHING columns — the pills broke mid-word and
                Approve/Decline fell off the right edge unreachable. A
                min-width makes the overflow real. */}
            {/* 720 → 820 for the hand-back column. The min-width is what makes
                the container's `overflow-x-auto` real, so the extra column
                scrolls INSIDE the card at 390px instead of widening the page —
                dropping it back would crush the pills again. */}
            <table className="w-full min-w-[820px] text-sm">
              <thead>
                <tr className="border-b border-themed text-left text-micro font-medium uppercase text-themed-dim">
                  <th className="py-2 pr-4">Editor</th>
                  <th className="w-px py-2 pr-4">Scope</th>
                  <th className="w-px py-2 pr-4">Status</th>
                  <th className="w-px py-2 pr-4">Handed back{releaseWindowLabel}</th>
                  <th className="w-px py-2 pr-4">Granted</th>
                  <th className="w-px py-2 pr-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {editors.map((row) => {
                  const rowBusy = busyId === row.id;
                  const state = editorRowState(row);
                  const application = applicationOf(row);
                  const hasApplication = Boolean(application);
                  const open = openIds.has(row.id);
                  return (
                    <Fragment key={row.id}>
                    <tr className="border-b border-themed last:border-0">
                      <td className="py-2.5 pr-4">
                        <div className="flex items-start gap-1.5">
                          {hasApplication ? (
                            <button
                              type="button"
                              onClick={() => toggleApplication(row.id)}
                              data-testid={`editor-application-toggle-${row.id}`}
                              aria-expanded={open}
                              aria-label={
                                open
                                  ? `Hide ${row.user.email}'s application`
                                  : `Show ${row.user.email}'s application`
                              }
                              className="mt-0.5 shrink-0 text-themed-dim transition-colors hover:text-themed"
                            >
                              {open ? (
                                <ChevronDown className="h-4 w-4" aria-hidden />
                              ) : (
                                <ChevronRight className="h-4 w-4" aria-hidden />
                              )}
                            </button>
                          ) : (
                            <span className="mt-0.5 w-4 shrink-0" aria-hidden />
                          )}
                          <div className="min-w-0">
                            <div className="font-medium text-themed">{row.user.name || row.user.email}</div>
                            <div className="text-xs text-themed-dim">{row.user.email}</div>
                            <button type="button" onClick={() => setProfilePerson({ id: row.userId, ...row.user })}
                              aria-label={`View profile for ${row.user.name || row.user.email}`} aria-haspopup="dialog"
                              className="mt-1 min-h-9 text-xs font-medium text-[var(--color-primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                              View profile
                            </button>
                            {/* The two PROMOTED columns, drawn straight from
                                the row — the reason they are promoted at all is
                                that this line must not cost a JSON parse per
                                editor. The panel below has the rest. */}
                            {(row.portfolioUrl || row.weeklyVideoCapacity) && (
                              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                                {row.portfolioUrl && isHttpUrl(row.portfolioUrl) && (
                                  <a
                                    href={row.portfolioUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 text-[var(--color-primary)] underline-offset-4 hover:underline"
                                  >
                                    <ExternalLink className="h-3 w-3" aria-hidden />
                                    Portfolio
                                  </a>
                                )}
                                {row.weeklyVideoCapacity != null && (
                                  <span className="inline-flex items-center gap-1 text-themed-dim">
                                    <Gauge className="h-3 w-3" aria-hidden />
                                    {row.weeklyVideoCapacity}/wk
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="w-px py-2.5 pr-4">
                        <button
                          type="button"
                          onClick={() => handleSetScope(row, !row.globalScope)}
                          // A pending applicant's scope is not editable: flipping
                          // it goes through the same POST that APPROVES them, so
                          // the toggle would silently let someone in.
                          disabled={rowBusy || !row.active || state === "pending"}
                          title="Click to flip scope"
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-themed px-2.5 py-1 text-xs font-medium text-themed-muted transition-colors hover:text-themed disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {row.globalScope ? (
                            <>
                              <Globe className="h-3 w-3" aria-hidden />
                              Global
                            </>
                          ) : (
                            <>
                              <Building2 className="h-3 w-3" aria-hidden />
                              Brand-scoped
                            </>
                          )}
                        </button>
                      </td>
                      <td className="w-px py-2.5 pr-4">
                        <span
                          data-testid={`editor-status-${row.id}`}
                          className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${
                            state === "active"
                              ? "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]"
                              : state === "pending"
                                ? "bg-[color-mix(in_srgb,var(--color-warning)_18%,transparent)] text-[var(--color-warning)]"
                                : "bg-[var(--surface-secondary)] text-themed-dim"
                          }`}
                        >
                          {state === "active"
                            ? "Active"
                            : state === "pending"
                              ? "Waiting for approval"
                              : "Revoked"}
                        </span>
                      </td>
                      <td className="w-px py-2.5 pr-4">
                        {/* `{releases}/{decided} · {ratePct}%` — the numerator
                            and the denominator TOGETHER, because a rate alone
                            hides that "100%" can mean one job out of one. "—"
                            when nothing has been decided in the window: there
                            is no rate to state, and 0% would read as a
                            measurement that was actually taken. */}
                        <div className="flex flex-col items-start gap-1">
                          <span
                            data-testid={`editor-release-rate-${row.id}`}
                            className="whitespace-nowrap tabular-nums text-themed-muted"
                          >
                            {row.releaseStats && row.releaseStats.decided > 0
                              ? `${row.releaseStats.releases}/${row.releaseStats.decided} · ${row.releaseStats.ratePct}%`
                              : "—"}
                          </span>
                          {row.releaseStats?.alertOpen && (
                            <span
                              data-testid="editor-release-alert"
                              className="whitespace-nowrap rounded-full bg-[color-mix(in_srgb,var(--color-warning)_18%,transparent)] px-2 py-0.5 text-xs font-semibold text-[var(--color-warning)]"
                            >
                              High hand-back rate
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="w-px whitespace-nowrap py-2.5 pr-4 text-themed-muted">
                        {/* A pending row has no grant date to show — `grantedAt`
                            defaults to the row's creation and would read as
                            though an admin had already acted. */}
                        {state === "pending"
                          ? `Applied ${new Date(row.grantedAt).toLocaleDateString()}`
                          : new Date(row.grantedAt).toLocaleDateString()}
                      </td>
                      <td className="w-px whitespace-nowrap py-2.5 pr-4 text-right">
                        {state === "pending" ? (
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleApprove(row)}
                              disabled={rowBusy}
                              data-testid={`editor-approve-${row.id}`}
                              className="inline-flex items-center gap-1.5 rounded-lg glass-button-primary px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {rowBusy ? (
                                <RippleLoader
                                  variant="inline"
                                  hideLabel
                                  color="current"
                                  label="Approving"
                                  size={12}
                                />
                              ) : (
                                <Check className="h-3.5 w-3.5" aria-hidden />
                              )}
                              Approve
                            </button>
                            {/* Turning an applicant down is the SAME soft
                                revoke: active=false. They stay on the list, and
                                `approvedAt` stays null, so "declined" and
                                "revoked after working" remain readable apart. */}
                            <button
                              type="button"
                              onClick={() => handleRevoke(row)}
                              disabled={rowBusy}
                              className="rounded-lg border border-themed px-2.5 py-1 text-xs font-medium text-[var(--color-danger)] transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              Decline
                            </button>
                          </div>
                        ) : row.active ? (
                          <button
                            type="button"
                            onClick={() => handleRevoke(row)}
                            disabled={rowBusy}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1 text-xs font-medium text-[var(--color-danger)] transition-colors hover:bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Ban className="h-3 w-3" aria-hidden />
                            Revoke
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleReactivate(row)}
                            disabled={rowBusy}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1 text-xs font-medium text-themed-muted transition-colors hover:text-themed disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" aria-hidden />
                            Reactivate
                          </button>
                        )}
                      </td>
                    </tr>
                    {hasApplication && open && (
                      <tr className="border-b border-themed last:border-0">
                        <td colSpan={6} className="bg-black/5 px-4 py-4 dark:bg-white/5">
                          <p className="mb-3 text-micro font-medium uppercase text-themed-dim">
                            {row.user.name || row.user.email}&apos;s application
                          </p>
                          <EditorApplicationSummary
                            answers={application}
                            testId={`editor-application-${row.id}`}
                          />
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <EditorTaxFormsSection />

      <EditorWithdrawalsSection />

      <EditorEarningsSection />
      </>
      )}
      <AdminPersonSheet person={profilePerson} view="editor" onClose={() => setProfilePerson(null)} />
    </motion.div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// EDITOR TAX CERTIFICATES — WHO HAS A W-8BEN / W-9 ON FILE
// ═══════════════════════════════════════════════════════════════════════════

/**
 * As `GET /api/admin/editor-tax-forms` serialises it (`AdminEditorTaxFormDto`).
 *
 * ⚠️ THERE IS NO KEY, NO URL AND NO FILENAME ON THIS TYPE, AND THAT IS THE
 * WHOLE DESIGN. A list is the surface that gets screenshotted, cached and
 * pasted into a support thread; a signed W-8BEN carries a legal name, a home
 * address, a date of birth and often a foreign TIN. So the list carries
 * PRESENCE, and opening a document is a separate, one-at-a-time, LOGGED action.
 */
interface TaxFormRow {
  editorUserId: string;
  editor: { name: string | null; email: string };
  usPerson: boolean | null;
  onFile: boolean;
  formType: string | null;
  label: string | null;
  uploadedAt: string | null;
}

interface TaxAccessRow {
  id: string;
  viewedByEmail: string;
  viewedAt: string;
}

/**
 * ⛔ THE TAX FILE. Owner, 2026-08-09: *"can I just send them a form through
 * ripple and they have to fill it out and reupload it into ripple and we're
 * good"*.
 *
 * This section is placed ABOVE the withdrawal queue on purpose: a withdrawal
 * cannot be raised without a form (the request is refused, and
 * `EditorWithdrawalRequest.taxFormId` is NOT NULL), so "who is missing one" is
 * the question that comes first in time.
 *
 * ⚠️ "OPEN THE FORM" IS RECORDED. Every retrieval writes an
 * `EditorTaxFormAccess` row naming the admin, and the log is shown back
 * immediately underneath — so the person who just opened a document sees that
 * the act was recorded. That visibility is the point; a silent audit log
 * changes nobody's behaviour.
 */
function EditorTaxFormsSection() {
  const [rows, setRows] = useState<TaxFormRow[] | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [accessesFor, setAccessesFor] = useState<string | null>(null);
  const [accesses, setAccesses] = useState<TaxAccessRow[]>([]);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/editor-tax-forms");
      if (res.ok) {
        const data = await res.json();
        setRows((data.editors as TaxFormRow[] | undefined) ?? []);
      }
    } catch {
      // leave whatever was there (or the loading state) in place
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function showBanner(message: string) {
    setBanner(message);
    setTimeout(() => setBanner(null), 8000);
  }

  async function openForm(row: TaxFormRow) {
    if (busyId) return;
    setBusyId(row.editorUserId);
    try {
      const res = await fetch("/api/admin/editor-tax-forms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ editorUserId: row.editorUserId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showBanner(`Error: ${data.error ?? "Could not open that form"}`);
        return;
      }
      setAccessesFor(row.editorUserId);
      setAccesses((data.accesses as TaxAccessRow[] | undefined) ?? []);
      showBanner(
        data.logged
          ? `Opened ${row.editor.email}'s ${data.label}. This was recorded against your account.`
          : `Opened ${row.editor.email}'s ${data.label}. ⚠️ The access log could NOT be written. Tell someone.`,
      );
      // A new tab, not a navigation: the link expires in two minutes and the
      // admin should not lose this page to it.
      window.open(data.downloadUrl as string, "_blank", "noopener,noreferrer");
    } catch {
      showBanner("Network error");
    } finally {
      setBusyId(null);
    }
  }

  const missing = (rows ?? []).filter((r) => !r.onFile);

  return (
    <Card className="p-5 space-y-4">
      <h2 className="text-lg font-semibold text-themed flex items-center gap-2">
        <FileText className="w-5 h-5 text-[var(--color-primary)]" />
        Editor tax forms
        {missing.length > 0 && (
          <span className="rounded-full bg-[color-mix(in_srgb,var(--color-warning)_18%,transparent)] px-2 py-0.5 text-xs font-semibold text-[var(--color-warning)]">
            {missing.length} missing
          </span>
        )}
      </h2>
      <p className="text-sm text-themed-muted -mt-2">
        Editors outside the US send back a signed <strong>W-8BEN</strong>; US
        ones send a <strong>W-9</strong>. Ripple keeps them on file and never
        sends them to the IRS.{" "}
        <strong>A withdrawal cannot be requested without one</strong>: that is
        the point of collecting it before the first payment rather than after.
        Opening a form here is <strong>recorded against your account</strong>.
      </p>

      {banner && (
        <div
          role="alert"
          className={`px-4 py-3 rounded-xl text-sm font-medium ${
            banner.startsWith("Error")
              ? "bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] text-[var(--color-danger)]"
              : "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]"
          }`}
        >
          {banner}
        </div>
      )}

      {rows === null ? (
        <div className="flex justify-center py-10">
          <RippleLoader variant="inline" label="Loading tax forms" size={20} />
        </div>
      ) : rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-themed-muted">
          No editors have set up a payout account yet.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-themed text-left text-micro font-medium uppercase text-themed-dim">
                <th className="py-2 pr-4">Editor</th>
                <th className="py-2 pr-4">US person?</th>
                <th className="py-2 pr-4">Form on file</th>
                <th className="py-2 pr-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const rowBusy = busyId === row.editorUserId;
                return (
                  <Fragment key={row.editorUserId}>
                    <tr className="border-b border-themed last:border-0">
                      <td className="py-2.5 pr-4">
                        <div className="font-medium text-themed">
                          {row.editor.name || row.editor.email}
                        </div>
                        <div className="text-xs text-themed-dim">
                          {row.editor.email}
                        </div>
                      </td>
                      <td className="py-2.5 pr-4 text-themed-muted">
                        {row.usPerson === null
                          ? "Not answered"
                          : row.usPerson
                            ? "Yes"
                            : "No"}
                      </td>
                      <td className="py-2.5 pr-4">
                        {row.onFile ? (
                          <span className="rounded-full bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] px-2 py-0.5 text-xs font-medium text-[var(--color-success)]">
                            {row.label}
                            {row.uploadedAt
                              ? ` · ${new Date(row.uploadedAt).toLocaleDateString()}`
                              : ""}
                          </span>
                        ) : (
                          <span className="rounded-full bg-[color-mix(in_srgb,var(--color-warning)_18%,transparent)] px-2 py-0.5 text-xs font-medium text-[var(--color-warning)]">
                            Missing: cannot be paid
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 pr-4 text-right">
                        {row.onFile ? (
                          <button
                            type="button"
                            onClick={() => void openForm(row)}
                            disabled={rowBusy}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1 text-xs font-medium text-themed-muted transition-colors hover:text-themed disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {rowBusy ? (
                              <RippleLoader
                                variant="inline"
                                hideLabel
                                color="current"
                                label="Opening"
                                size={12}
                              />
                            ) : (
                              <Eye className="h-3 w-3" aria-hidden />
                            )}
                            Open form (logged)
                          </button>
                        ) : (
                          <span className="text-xs text-themed-dim">—</span>
                        )}
                      </td>
                    </tr>
                    {accessesFor === row.editorUserId && (
                      <tr className="border-b border-themed last:border-0">
                        <td colSpan={4} className="py-2.5 pr-4">
                          <p className="mb-1 text-xs font-medium text-themed-muted">
                            Who has opened {row.editor.email}&apos;s tax
                            documents
                          </p>
                          <ul className="space-y-0.5 text-xs text-themed-dim">
                            {accesses.map((a) => (
                              <li key={a.id}>
                                {new Date(a.viewedAt).toLocaleString()}:{" "}
                                {a.viewedByEmail}
                              </li>
                            ))}
                          </ul>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// EDITOR WITHDRAWAL REQUESTS — WHERE THE OWNER ACTS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * As `GET /api/admin/editor-withdrawals` serialises it
 * (`AdminEditorWithdrawalDto`). Re-declared here rather than imported because a
 * Next route module may only export handlers, and the lib module that owns the
 * type imports Prisma — the same reason `EarningRow` above is a local shape.
 */
interface WithdrawalRow {
  id: string;
  editorUserId: string;
  amountCents: number;
  amountCredits: string;
  /** The STORED value — REQUESTED / SETTLED / CANCELLED. Drives behaviour. */
  status: string;
  /**
   * The word to SHOW — "Pending" / "Paid" / "Cancelled" (owner 2026-08-14).
   * Derived on the SERVER by the same helper the editor's own route uses, so
   * this queue and the editor's card always call one row the same thing.
   */
  statusLabel: string;
  /** MASKED. The real address only ever went to the owner's notification email. */
  payoutMethod?: "PAYPAL" | "WISE";
  paypalEmailMasked: string;
  requestedAt: string;
  settledAt: string | null;
  cancelledAt: string | null;
  editor: { name: string | null; email: string };
}

/**
 * The queue the withdrawal notification email links to
 * (`/admin?tab=editors`) — owner, 2026-08-09: "dont make it automatically then
 * just have it send a notification to my email".
 *
 * ⛔ "MARK PAID" DOES NOT PAY. It records that the owner sent the money from
 * PayPal BY HAND. The copy below says so in as many words, because an admin who
 * believes the button sends money will never open PayPal — and the editor is
 * then marked paid and never actually paid.
 */
function EditorWithdrawalsSection() {
  const [liabilities, setLiabilities] = useState<import("@/lib/editor/liabilities").EditorLiabilities | null>(null);
  const [requests, setRequests] = useState<WithdrawalRow[] | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/editor-withdrawals");
      if (res.ok) {
        const data = await res.json();
        // `?? []` so an older/partial response renders the empty state rather
        // than crashing the whole tab — the same defensiveness the earnings
        // section applies to `trialSubsidy`.
        setRequests((data.requests as WithdrawalRow[] | undefined) ?? []);
        setLiabilities(data.liabilities ?? null);
      }
    } catch {
      // leave whatever was there (or the loading state) in place
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function showBanner(message: string) {
    setBanner(message);
    setTimeout(() => setBanner(null), 6000);
  }

  async function decide(row: WithdrawalRow, action: "SETTLE" | "CANCEL") {
    if (busyId) return;
    setBusyId(row.id);
    try {
      const res = await fetch("/api/admin/editor-withdrawals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: row.id,
          action,
          note: noteFor === row.id ? note.trim() || undefined : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showBanner(`Error: ${data.error ?? "Could not update the request"}`);
        return;
      }
      showBanner(
        action === "SETTLE"
          ? `Marked paid: ${row.editor.name || row.editor.email}, $${row.amountCredits}. This recorded YOUR payment. Ripple sent nothing.`
          : `Cancelled: ${row.editor.name || row.editor.email} can request that balance again.`,
      );
      setNoteFor(null);
      setNote("");
      await load();
    } catch {
      showBanner("Network error");
    } finally {
      setBusyId(null);
    }
  }

  const open = (requests ?? []).filter((r) => r.status === "REQUESTED");

  return (
    <Card className="p-5 space-y-4">
      <h2 className="text-lg font-semibold text-themed flex items-center gap-2">
        <HandCoins className="w-5 h-5 text-[var(--color-primary)]" />
        Editor withdrawal requests
        {open.length > 0 && (
          <span className="rounded-full bg-[color-mix(in_srgb,var(--color-warning)_18%,transparent)] px-2 py-0.5 text-xs font-semibold text-[var(--color-warning)]">
            {open.length} waiting
          </span>
        )}
      </h2>
      <p className="text-sm text-themed-muted -mt-2">
        Editors ask to be paid once they have earned at least 10 credits
        ($10.00). <strong>Ripple sends nothing automatically.</strong> Pay the
        Wise or PayPal address from the notification email by hand, then mark the request
        paid here: that records YOUR payment and stops the amount counting
        against their balance. It does not send money. Cancelling releases
        the amount so the editor can request it again.
      </p>

      {banner && (
        <div
          role="alert"
          className={`px-4 py-3 rounded-xl text-sm font-medium ${
            banner.startsWith("Error")
              ? "bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] text-[var(--color-danger)]"
              : "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]"
          }`}
        >
          {banner}
        </div>
      )}

      {liabilities && <div className="space-y-3" data-testid="editor-liabilities">
        <h3 className="font-semibold text-themed">Editor balances</h3>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {([["Total owed", liabilities.totals.outstandingCents], ["Pending requests", liabilities.totals.reservedCents], ["Not requested", liabilities.totals.availableCents], ["Paid", liabilities.totals.paidCents]] as const).map(([label,cents]) => <div key={label} className="rounded-lg border border-themed p-3"><p className="text-xs text-themed-muted">{label}</p><p className="text-xl font-semibold text-themed">${(cents / 100).toFixed(2)}</p></div>)}
        </div>
        <p className="text-xs text-themed-muted">All recorded earnings, less payments already settled. Pending requests are included in total owed. Activity limits below do not limit these balances.</p>
        <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="text-left text-themed-muted"><th className="py-2 pr-4">Editor</th><th className="py-2 pr-4">Owed</th><th className="py-2 pr-4">Pending</th><th className="py-2 pr-4">Not requested</th><th className="py-2">Paid</th></tr></thead><tbody>{liabilities.editors.map(editor => <tr key={editor.editorUserId} className="border-t border-themed"><td className="py-2 pr-4"><span className="block">{editor.name || editor.email}</span>{editor.name && <span className="text-xs text-themed-muted">{editor.email}</span>}</td>{[editor.outstandingCents,editor.reservedCents,editor.availableCents,editor.paidCents].map((cents,index)=><td key={index} className="py-2 pr-4 tabular-nums">${(cents/100).toFixed(2)}</td>)}</tr>)}</tbody></table></div>
      </div>}

      {requests === null ? (
        <div className="flex justify-center py-10">
          <RippleLoader variant="inline" label="Loading withdrawal requests" size={20} />
        </div>
      ) : requests.length === 0 ? (
        <p className="py-6 text-center text-sm text-themed-muted">
          No withdrawal requests yet.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-themed text-left text-micro font-medium uppercase text-themed-dim">
                <th className="py-2 pr-4">Editor</th>
                <th className="py-2 pr-4">Amount</th>
                <th className="py-2 pr-4">Payout destination</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2 pr-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {requests.map((row) => {
                const rowBusy = busyId === row.id;
                const isOpen = row.status === "REQUESTED";
                return (
                  <Fragment key={row.id}>
                    <tr className="border-b border-themed last:border-0">
                      <td className="py-2.5 pr-4">
                        <div className="font-medium text-themed">
                          {row.editor.name || row.editor.email}
                        </div>
                        <div className="text-xs text-themed-dim">{row.editor.email}</div>
                      </td>
                      <td className="py-2.5 pr-4">
                        {/* BOTH units, always — the credits/dollars confusion is
                            a live hazard on this feature. */}
                        <div className="font-medium text-themed">${row.amountCredits}</div>
                        <div className="text-xs text-themed-dim">
                          {row.amountCredits} credits
                        </div>
                      </td>
                      <td className="py-2.5 pr-4 text-xs text-themed-dim">
                        {/* MASKED. The full address is in the notification
                            email, which is the surface the owner pays from. */}
                        {row.payoutMethod === "WISE" ? "Wise" : "PayPal"} · <span>{row.paypalEmailMasked}</span>
                      </td>
                      <td className="py-2.5 pr-4">
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                            isOpen
                              ? "bg-[color-mix(in_srgb,var(--color-warning)_18%,transparent)] text-[var(--color-warning)]"
                              : row.status === "SETTLED"
                                ? "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]"
                                : "bg-[var(--surface-secondary)] text-themed-dim"
                          }`}
                        >
                          {/* ⚠️ THE SERVER'S LABEL, NOT A LOCAL MAPPING.
                              Owner 2026-08-14 reads "Pending"/"Paid"; the
                              stored values are still REQUESTED/SETTLED. This
                              used to derive its own words here, which is
                              exactly how this screen and the editor's own card
                              would come to disagree about one row. */}
                          {row.statusLabel}
                        </span>
                      </td>
                      <td className="py-2.5 pr-4 text-right">
                        {isOpen ? (
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setNoteFor(noteFor === row.id ? null : row.id);
                                setNote("");
                              }}
                              className="rounded-lg border border-themed px-2.5 py-1 text-xs font-medium text-themed-muted transition-colors hover:text-themed"
                            >
                              Note
                            </button>
                            <button
                              type="button"
                              onClick={() => void decide(row, "SETTLE")}
                              disabled={rowBusy}
                              className="inline-flex items-center gap-1.5 rounded-lg glass-button-primary px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {rowBusy ? (
                                <RippleLoader variant="inline" hideLabel color="current" label="Saving" size={12} />
                              ) : (
                                <Check className="h-3.5 w-3.5" aria-hidden />
                              )}
                              I paid this
                            </button>
                            <button
                              type="button"
                              onClick={() => void decide(row, "CANCEL")}
                              disabled={rowBusy}
                              className="rounded-lg border border-themed px-2.5 py-1 text-xs font-medium text-[var(--color-danger)] transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs text-themed-dim">
                            {row.settledAt
                              ? new Date(row.settledAt).toLocaleDateString()
                              : row.cancelledAt
                                ? new Date(row.cancelledAt).toLocaleDateString()
                                : "—"}
                          </span>
                        )}
                      </td>
                    </tr>
                    {noteFor === row.id && isOpen && (
                      <tr className="border-b border-themed last:border-0">
                        <td colSpan={5} className="py-2.5 pr-4">
                          <label
                            htmlFor={`withdrawal-note-${row.id}`}
                            className="mb-1 block text-xs font-medium text-themed-muted"
                          >
                            Your note: a payment transaction id, a date, anything.
                            It is a record of what YOU did, not provider evidence.
                          </label>
                          <input
                            id={`withdrawal-note-${row.id}`}
                            type="text"
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            maxLength={500}
                            placeholder="Payment reference"
                            className="h-9 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-sm text-themed"
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

interface EarningRow {
  id: string;
  editorUserId: string;
  amountCents: number;
  currency: string;
  status: string;
  createdAt: string;
  editor: { name: string | null; email: string };
  creatorName: string | null;
}

/**
 * The free trial's auto-edit subsidy, as `GET /api/admin/editor-earnings`
 * serialises it (`TrialSubsidySummary`, lib/editor/trial-subsidy.ts).
 *
 * Re-declared here rather than imported because a Next route module may only
 * export handlers, and the lib module that owns the type imports Prisma — the
 * same reason `EarningRow` above is a local shape. The route annotates its
 * response with the real type, so a shape change fails THERE.
 */
interface TrialSubsidyBucketDto {
  totalCents: number;
  totalCredits: string;
  jobCount: number;
}

interface TrialSubsidyDto {
  allTime: TrialSubsidyBucketDto;
  thisMonth: TrialSubsidyBucketDto;
  lastMonth: TrialSubsidyBucketDto;
  thisMonthKey: string;
  lastMonthKey: string;
  centsPerEdit: number;
  editsPerTrial: number;
  maxPerTrialCents: number;
}

function usd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/**
 * The payout wiring's admin surface. No destination is stored anywhere (see
 * the route docblock) — rail/email/name are entered per send, exactly what
 * `sendEditorPayout` takes as its `destination` argument.
 */
function EditorEarningsSection() {
  const [earnings, setEarnings] = useState<EarningRow[] | null>(null);
  const [payoutsEnabled, setPayoutsEnabled] = useState(false);
  const [trialSubsidy, setTrialSubsidy] = useState<TrialSubsidyDto | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [openRowId, setOpenRowId] = useState<string | null>(null);
  const [rail, setRail] = useState<"WISE" | "PAYPAL">("WISE");
  const [destEmail, setDestEmail] = useState("");
  const [destName, setDestName] = useState("");
  const [sendingId, setSendingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/editor-earnings");
      if (res.ok) {
        const data = await res.json();
        setEarnings(data.earnings);
        setPayoutsEnabled(Boolean(data.payoutsEnabled));
        // `?? null` so an older/partial response renders the card without the
        // subsidy block rather than crashing the whole earnings section.
        setTrialSubsidy((data.trialSubsidy as TrialSubsidyDto | undefined) ?? null);
      }
    } catch {
      // leave whatever was there (or the loading state) in place
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function showBanner(message: string) {
    setBanner(message);
    setTimeout(() => setBanner(null), 6000);
  }

  function openPayForm(row: EarningRow) {
    setOpenRowId(row.id);
    setRail("WISE");
    setDestEmail(row.editor.email);
    setDestName(row.editor.name || "");
  }

  async function handlePay(e: React.FormEvent, row: EarningRow) {
    e.preventDefault();
    if (sendingId) return;
    setSendingId(row.id);
    try {
      const res = await fetch("/api/admin/editor-earnings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          earningId: row.id,
          rail,
          email: destEmail.trim(),
          name: destName.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showBanner(`Error: ${data.error ?? "Payout failed"}`);
        return;
      }
      showBanner(`Paid ${row.editor.name || row.editor.email} via ${data.rail}.`);
      setOpenRowId(null);
      await load();
    } catch {
      showBanner("Network error");
    } finally {
      setSendingId(null);
    }
  }

  return (
    <Card className="p-5 space-y-4">
      <h2 className="text-lg font-semibold text-themed flex items-center gap-2">
        <Wallet className="w-5 h-5 text-[var(--color-primary)]" />
        Editor earnings
      </h2>
      <p className="text-sm text-themed-muted -mt-2">
        RECORDED earnings awaiting payout. Money movement stays behind{" "}
        <code>EDITOR_PAYOUT_ENABLED</code>:{" "}
        {payoutsEnabled ? (
          <span className="font-medium text-[var(--color-success)]">currently ON</span>
        ) : (
          <span className="font-medium text-themed-dim">
            currently OFF: every send below will be refused
          </span>
        )}
        . Turning it off during an incident stops sends immediately (no restart
        needed): that flag is the kill switch.
      </p>

      <TrialSubsidyPanel summary={trialSubsidy} />

      {banner && (
        <div
          role="alert"
          className={`px-4 py-3 rounded-xl text-sm font-medium ${
            banner.startsWith("Error") ? "bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] text-[var(--color-danger)]" : "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]"
          }`}
        >
          {banner}
        </div>
      )}

      {earnings === null ? (
        <div className="flex justify-center py-10">
          <RippleLoader variant="inline" label="Loading earnings" size={20} />
        </div>
      ) : earnings.length === 0 ? (
        <p className="py-6 text-center text-sm text-themed-muted">
          No unpaid earnings.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-themed text-left text-micro font-medium uppercase text-themed-dim">
                <th className="py-2 pr-4">Editor</th>
                <th className="py-2 pr-4">Creator</th>
                <th className="py-2 pr-4">Amount</th>
                <th className="py-2 pr-4">Recorded</th>
                <th className="py-2 pr-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {earnings.map((row) => (
                <Fragment key={row.id}>
                  <tr className="border-b border-themed last:border-0">
                    <td className="py-2.5 pr-4">
                      <div className="font-medium text-themed">
                        {row.editor.name || row.editor.email}
                      </div>
                      <div className="text-xs text-themed-dim">{row.editor.email}</div>
                    </td>
                    <td className="py-2.5 pr-4 text-themed-muted">
                      {row.creatorName || "Unavailable"}
                    </td>
                    <td className="py-2.5 pr-4 text-themed-muted">
                      <div>
                        ${(row.amountCents / 100).toFixed(2)} {row.currency}
                      </div>
                      {/* The owner states editor pay in CREDITS ("3.5 credits
                          per vid"), and 1 credit = $1, so show both — an admin
                          reconciling a payout against the spec should not have
                          to do the conversion in their head. */}
                      <div className="text-xs text-themed-dim">
                        {formatCredits(row.amountCents)} credits
                      </div>
                    </td>
                    <td className="py-2.5 pr-4 text-themed-muted">
                      {new Date(row.createdAt).toLocaleDateString()}
                    </td>
                    <td className="py-2.5 pr-4 text-right">
                      <button
                        type="button"
                        onClick={() =>
                          openRowId === row.id ? setOpenRowId(null) : openPayForm(row)
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1 text-xs font-medium text-themed-muted transition-colors hover:text-themed"
                      >
                        <Send className="h-3 w-3" aria-hidden />
                        {openRowId === row.id ? "Cancel" : "Pay"}
                      </button>
                    </td>
                  </tr>
                  {openRowId === row.id && (
                    <tr className="border-b border-themed last:border-0">
                      <td colSpan={5} className="bg-black/5 dark:bg-white/5 px-4 py-3">
                        <form
                          onSubmit={(e) => handlePay(e, row)}
                          className="flex flex-wrap items-end gap-3"
                        >
                          <div>
                            <label
                              htmlFor={`rail-${row.id}`}
                              className="mb-1 block text-xs font-medium text-themed-muted"
                            >
                              Rail
                            </label>
                            <SelectField
                              id={`rail-${row.id}`}
                              value={rail}
                              onValueChange={(v) => setRail(v as "WISE" | "PAYPAL")}
                              className="w-auto"
                              options={[
                                { value: "WISE", label: "Wise" },
                                { value: "PAYPAL", label: "PayPal" },
                              ]}
                            />
                          </div>
                          <div className="flex-1 min-w-[180px]">
                            <label
                              htmlFor={`email-${row.id}`}
                              className="mb-1 block text-xs font-medium text-themed-muted"
                            >
                              Payout email
                            </label>
                            <input
                              id={`email-${row.id}`}
                              type="email"
                              required
                              value={destEmail}
                              onChange={(e) => setDestEmail(e.target.value)}
                              className="h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-sm text-themed"
                            />
                          </div>
                          <div className="flex-1 min-w-[160px]">
                            <label
                              htmlFor={`name-${row.id}`}
                              className="mb-1 block text-xs font-medium text-themed-muted"
                            >
                              Legal name
                            </label>
                            <input
                              id={`name-${row.id}`}
                              type="text"
                              required
                              value={destName}
                              onChange={(e) => setDestName(e.target.value)}
                              className="h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-sm text-themed"
                            />
                          </div>
                          <button
                            type="submit"
                            disabled={sendingId === row.id}
                            className="inline-flex h-10 items-center gap-1.5 rounded-lg glass-button-primary px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {sendingId === row.id ? (
                              <RippleLoader
                                variant="inline"
                                hideLabel
                                color="current"
                                label="Sending"
                                size={14}
                              />
                            ) : (
                              <Send className="h-4 w-4" aria-hidden />
                            )}
                            Send payout
                          </button>
                        </form>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/**
 * ═══ WHAT THE FREE TRIAL COST — the owner's question, answered on screen ═══
 *
 * Owner, 2026-08-08, verbatim: *"they get five posts autoposted for free and
 * auto-warm up and auto-edited. For the posting and warm up, that's already
 * included with my partnership but auto-editing is not. I'm going to have to
 * subsidize that."*
 *
 * Posting and warm-up cost nothing. A DELIVERED edit accrues real cash to a
 * human editor, so the trial is the one signup that can put money on Ripple's
 * books with $0 of revenue behind it. This panel is where that money is
 * visible, and it lives in the earnings card because that is the surface an
 * admin already opens to look at editor money.
 *
 * ⚠️ IT SHOWS "LAST MONTH" FIRST BECAUSE THAT IS THE QUESTION. Not a running
 * total, not a 30-day window — the previous CALENDAR month, which is what
 * someone reconciling a month actually asks for.
 */
function TrialSubsidyPanel({ summary }: { summary: TrialSubsidyDto | null }) {
  if (!summary) return null;

  return (
    <div
      data-testid="trial-subsidy"
      className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-4"
    >
      <h3 className="text-sm font-semibold text-themed">
        Free-trial auto-edit subsidy
      </h3>
      <p className="mt-1 text-xs text-themed-muted">
        Editor pay accrued on edits submitted by accounts running on a free
        trial: $0 revenue, real cost. Posting and warm-up are covered by the
        posting partnership and are not counted here.
      </p>

      <dl className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <dt className="text-xs text-themed-dim">
            Last month ({summary.lastMonthKey})
          </dt>
          <dd className="text-lg font-semibold text-themed">
            {usd(summary.lastMonth.totalCents)}
          </dd>
          <dd className="text-xs text-themed-dim">
            {summary.lastMonth.jobCount} edit
            {summary.lastMonth.jobCount === 1 ? "" : "s"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-themed-dim">
            This month ({summary.thisMonthKey})
          </dt>
          <dd className="text-lg font-semibold text-themed">
            {usd(summary.thisMonth.totalCents)}
          </dd>
          <dd className="text-xs text-themed-dim">
            {summary.thisMonth.jobCount} edit
            {summary.thisMonth.jobCount === 1 ? "" : "s"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-themed-dim">All time</dt>
          <dd className="text-lg font-semibold text-themed">
            {usd(summary.allTime.totalCents)}
          </dd>
          <dd className="text-xs text-themed-dim">
            {summary.allTime.jobCount} edit
            {summary.allTime.jobCount === 1 ? "" : "s"}
          </dd>
        </div>
      </dl>

      <p className="mt-3 text-xs text-themed-dim">
        Each trial account is capped at {summary.editsPerTrial} subsidised edits
        at {usd(summary.centsPerEdit)} each, so the most any ONE trial signup can
        ever cost is <strong>{usd(summary.maxPerTrialCents)}</strong>. Figures
        count requests submitted after the trial stamp shipped; earlier rows are
        not attributable and read as $0.
      </p>
    </div>
  );
}
