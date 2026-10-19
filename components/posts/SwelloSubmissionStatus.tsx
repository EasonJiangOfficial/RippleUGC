"use client";
import { useId, useRef, useState } from "react";
import { Clock } from "lucide-react";
import { Checkbox } from "@/components/shadcn/checkbox";
import { Button } from "@/components/shadcn/button";
import type { SwelloSubmissionState } from "@/lib/swello/target-schedule";
import { normalizeConfirmationWarningCodes } from "@/lib/swello/confirmation-warning-codes";
import { isSwelloEditUnconfirmed } from "@/lib/swello/edit-response";
import { swelloRefusalCopy, swelloRefusalCopyNoCredits } from "@/lib/swello/refusal-copy";
import { APPROVAL_DEADLINE_LEAD_MS, SWELLO_MAX_JITTER_MS } from "@/lib/scheduling/lead-time";

export type SwelloConfirmationAction = { operationId: string; expectedVersion: number };
/** The confirm endpoint's answer: a status, or a refusal with its reason code. */
export type SwelloConfirmOutcome = string | { status: string; code?: string | null; creditsBack?: boolean };
/** A refused confirm in words; "credits are back" only when the server says so. */
function refusedCopy(result: Exclude<SwelloConfirmOutcome, string>) {
  return result.creditsBack === false ? swelloRefusalCopyNoCredits(result.code) : swelloRefusalCopy(result.code);
}
type Confirm = (action: SwelloConfirmationAction) => Promise<SwelloConfirmOutcome>;
type Target = { label?: string; submissionStatus?: SwelloSubmissionState | null; confirmationWarningCodes?: readonly string[] | null; confirmationAction?: SwelloConfirmationAction | null };
const WARNING_COPY: Record<string, string> = {
  posts_too_close: "This account has another post within six hours of this time.",
  outside_posting_window: "This time is outside the 8 AM–2 AM Eastern posting window.",
  drive_url: "The video uses a Google Drive link. A direct video link may load faster.",
  facebook_not_linked: "Facebook cross-posting was requested, but this Instagram account has no linked Facebook page.",
  duplicate_video: "This video is already scheduled or posted on this account.",
};
const COPY: Record<SwelloSubmissionState, { title: string; detail: string }> = {
  PENDING: { title: "Scheduling…", detail: "Saved in Ripple. The scheduling service has not confirmed receipt." },
  UNCONFIRMED: { title: "Scheduling not confirmed", detail: "The scheduling outcome has not been verified." },
  CONFIRMATION_REQUIRED: { title: "Confirmation required", detail: "Review these warnings before scheduling." },
  REFUSED: { title: "Scheduling refused", detail: "The scheduling service did not accept this schedule." },
  PENDING_CONFIRMATION: { title: "Awaiting confirmation", detail: "The schedule was received, but acceptance has not been verified." },
  ACCEPTED: { title: "Scheduled", detail: "The schedule is accepted. Publication is tracked separately." },
};

// ─── What a Boosted save tells the creator (spec §2.7/§2.8, B8) ──────────────
//
// Every save / reschedule / toggle of a post owned by Swello answers with the
// outcome beside its own fields (see the note at the top of PATCH
// /api/posts/[id]): `held` (waiting for approval, STILL scheduled with Swello),
// `swello` (what the partner did) and `scheduleWarning` (the sentence to show
// INSTEAD of a success toast). A held, blocked, refused or unconfirmed outcome
// is never "Locked in".

/** `kind` is what a batch summary counts; `tone` and `message` are what a row shows. */
export type BoostedSaveKind = "success" | "held" | "sent" | "unconfirmed" | "not-taken" | "warning";
export type BoostedSaveNotice = { tone: "success" | "info" | "warning"; message: string; kind: BoostedSaveKind };

const HELD_SENTENCE = "Saved and scheduled with the posting partner, but on hold. It will not post until you approve it.";
/** A held save whose approval cutoff (3h before its earliest posting time) already passed. */
export const HELD_TOO_LATE_SENTENCE = "Saved, but it posts too soon to approve: approval closes 3 hours before it posts. It will be taken off the schedule within minutes and its credits returned. Pick a later time to keep it.";
const SENT_SENTENCE = "Sent to the posting partner. Each platform's time shows here once they confirm it.";
const EDIT_REQUESTED_SENTENCE = "Change requested. The posting partner has not confirmed it yet. Check the post before changing it again.";
const NOT_CONFIRMED_SENTENCE ="Your change is saved, but the posting partner has not confirmed it yet. Check the post before changing it again.";
const BAD_OUTCOME_SENTENCE: Record<string, string> = {
  REFUSED: "Your change is saved, but the posting partner did not accept it. Pick a new time to send it again.",
  BLOCKED: "Your change is saved, but it was not sent to the posting partner yet.",
  DISABLED: "Your change is saved, but sending to the posting partner is switched off right now.",
  PENDING_CONFIRMATION: "Sent to the posting partner. Waiting for them to confirm.",
  ERROR: "Your change is saved, but the posting partner has not confirmed it. Check the post before changing it again.",
};

/**
 * The toast for a 2xx answer. Never "success" for a held, blocked, refused,
 * unconfirmed or still-pending Boosted outcome; the server's own sentence wins
 * whenever it sent one. A response with none of the Boosted fields is an
 * ordinary save and gets `successMessage`.
 */
export function boostedSaveNotice(httpStatus: number, body: unknown, successMessage: string): BoostedSaveNotice {
  const data = (body && typeof body === "object" ? body : {}) as { held?: unknown; swello?: unknown; scheduleWarning?: unknown; approvalTooLate?: unknown };
  const warning = typeof data.scheduleWarning === "string" && data.scheduleWarning.trim() ? data.scheduleWarning : null;
  const swello = typeof data.swello === "string" ? data.swello : null;
  // The partner did not take it (or has not said): the time is saved, nothing is scheduled.
  if (swello && !["RECEIPT_PENDING", "AT_SWELLO", "RESULTS"].includes(swello)) {
    const kind = NOT_TAKEN_OUTCOMES.has(swello) ? "not-taken" : "unconfirmed";
    return { tone: "warning", kind, message: warning ?? BAD_OUTCOME_SENTENCE[swello] ?? NOT_CONFIRMED_SENTENCE };
  }
  // Held, but the approval cutoff already passed: never a held "success".
  if (data.held === true && data.approvalTooLate === true) return { tone: "warning", kind: "warning", message: HELD_TOO_LATE_SENTENCE };
  // A remote edit is only a request until every result is a confirmed receipt.
  const isEdit = !!body && typeof body === "object" && "swelloEdit" in body;
  if (isEdit && isSwelloEditUnconfirmed(httpStatus, body)) {
    return { tone: "info", kind: "unconfirmed", message: warning ?? EDIT_REQUESTED_SENTENCE };
  }
  if (!isEdit && httpStatus === 202) return { tone: "warning", kind: "unconfirmed", message: warning ?? NOT_CONFIRMED_SENTENCE };
  if (data.held === true) return { tone: "info", kind: "held", message: HELD_SENTENCE };
  if (swello === "RECEIPT_PENDING") return { tone: "info", kind: "sent", message: SENT_SENTENCE };
  if (warning) return { tone: "warning", kind: "warning", message: warning };
  return { tone: "success", kind: "success", message: successMessage };
}

const NOT_TAKEN_OUTCOMES = new Set(["REFUSED", "BLOCKED", "DISABLED"]);

// ─── A batch of Boosted saves (B8 on the batch path) ─────────────────────────
//
// The batch runners (lib/planner/*) keep only each row's id, so the panels tap
// the save responses on their way through and keep every row's notice by post
// id. Both create doors are read: POST /api/posts answers one row, POST
// /api/posts/batch-plan answers `outcomes[]` with a `postId` each.
export function tapBoostedSaveNotices(call: typeof fetch, record: (postId: string, notice: BoostedSaveNotice) => void): typeof fetch {
  return async (...args: Parameters<typeof fetch>) => {
    const res = await call(...args);
    const url = typeof args[0] === "string" ? args[0] : args[0] instanceof URL ? args[0].href : args[0].url;
    const path = url.split("?")[0];
    if (!res.ok || (args[1]?.method ?? "GET").toUpperCase() !== "POST" || (path !== "/api/posts" && path !== "/api/posts/batch-plan")) return res;
    try {
      const body = await res.clone().json() as { id?: unknown; outcomes?: unknown };
      if (typeof body?.id === "string") record(body.id, boostedSaveNotice(res.status, body, ""));
      if (Array.isArray(body?.outcomes)) {
        for (const row of body.outcomes as Array<{ postId?: unknown }>) {
          if (row && typeof row.postId === "string") record(row.postId, boostedSaveNotice(200, row, ""));
        }
      }
    } catch { /* No readable body: the runner reports the row on its own. */ }
    return res;
  };
}

const BATCH_KIND_LABEL: Record<Exclude<BoostedSaveKind, "success">, string> = {
  held: "waiting for approval",
  sent: "sent to the posting partner",
  unconfirmed: "not confirmed by the posting partner yet",
  "not-taken": "not taken by the posting partner",
  warning: "need a look",
};

/**
 * "3 scheduled, 1 waiting for approval, 1 not taken by the posting partner."
 * `null` when every row that landed is a real success, so the caller keeps its
 * own line. Never says "All N scheduled" while any row is held, unconfirmed or
 * refused.
 */
export function boostedBatchSummaryLine(landed: ReadonlyArray<BoostedSaveNotice | undefined>, failed: number, doneVerb = "scheduled"): string | null {
  if (landed.every(notice => !notice || notice.kind === "success")) return null;
  const counts = new Map<BoostedSaveKind, number>();
  for (const notice of landed) counts.set(notice?.kind ?? "success", (counts.get(notice?.kind ?? "success") ?? 0) + 1);
  const parts = [
    ...(counts.get("success") ? [`${counts.get("success")} ${doneVerb}`] : []),
    ...(Object.keys(BATCH_KIND_LABEL) as Array<keyof typeof BATCH_KIND_LABEL>).filter(kind => counts.get(kind)).map(kind => `${counts.get(kind)} ${BATCH_KIND_LABEL[kind]}`),
    ...(failed ? [`${failed} failed`] : []),
  ];
  return `${parts.join(", ")}.`;
}

// ─── "Waiting for approval · approve by <deadline, ET>" ──────────────────────
//
// The server derives the deadline (lib/swello/approval-deadline.ts) and ships it
// on GET /api/posts and /api/posts/[id]. A row without it works it out from the
// same two constants (lib/scheduling/lead-time.ts): approval closes 3h before
// the earliest JITTERED Swello time (up to 60 min off the requested one).
//
// "too-late" with `live`: the cutoff passed but the post is still at Swello
// (e.g. saved under 3h + jitter ahead); the sweep takes it off within minutes.
// Never an "approve by" time in the past.
export type HeldApproval = { kind: "deadline"; at: Date } | { kind: "too-late"; live?: boolean };
type HeldApprovalSource = {
  status?: string | null;
  publishTransport?: string | null;
  scheduledAt: string;
  approvalDeadline?: string | null;
  approvalTooLate?: boolean;
  targets?: ReadonlyArray<{ remoteScheduledFor?: string | null; status?: string | null }> | null;
};

/** The approval state of a HELD Boosted post at Swello; null for any other post. */
export function heldApproval(post: HeldApprovalSource, now: number = Date.now()): HeldApproval | null {
  if (post.status !== "PENDING_APPROVAL") return null;
  if (post.publishTransport !== "SWELLO" && post.publishTransport !== "SWELLO_PENDING") return null;
  const served = post.approvalDeadline ? Date.parse(post.approvalDeadline) : NaN;
  if (post.approvalDeadline === null) return { kind: "too-late" };
  if (post.approvalTooLate === true) return Number.isFinite(served) ? { kind: "too-late", live: true } : { kind: "too-late" };
  if (Number.isFinite(served)) return deadlineOrClosed(served, now);
  const live = (post.targets ?? [])
    .filter(target => !["FAILED", "CANCELLED", "REJECTED"].includes(target.status ?? ""))
    .map(target => (target.remoteScheduledFor ? Date.parse(target.remoteScheduledFor) : NaN))
    .filter(Number.isFinite);
  const earliest = live.length ? Math.min(...live) : Date.parse(post.scheduledAt) - SWELLO_MAX_JITTER_MS;
  return Number.isFinite(earliest) ? deadlineOrClosed(earliest - APPROVAL_DEADLINE_LEAD_MS, now) : null;
}

const deadlineOrClosed = (at: number, now: number): HeldApproval => (at <= now ? { kind: "too-late", live: true } : { kind: "deadline", at: new Date(at) });

export function easternDeadlineLabel(at: Date): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(at) + " ET";
}

function heldApprovalParts(held: HeldApproval): [string, string] {
  return held.kind === "too-late"
    ? (held.live ? ["Too late to approve ·", "coming off the schedule"] : ["Taken off the schedule ·", "not approved in time"])
    : ["Waiting for approval ·", `approve by ${easternDeadlineLabel(held.at)}`];
}

export function heldApprovalText(held: HeldApproval): string {
  return heldApprovalParts(held).join(" ");
}

/**
 * The held-post state as a tag (planner row, standalone) or, with `plain`, as
 * the typographic status inside a banner that already carries the tint. Each
 * half never splits, so a narrow column wraps between "Waiting for approval ·"
 * and "approve by Oct 17, 9:40 PM ET" instead of orphaning "ET".
 */
export function WaitingForApprovalChip({ held, className = "", testId = "waiting-for-approval-chip", plain = false }: { held: HeldApproval; className?: string; testId?: string; plain?: boolean }) {
  const tone = held.kind === "too-late" ? "var(--color-danger)" : "var(--color-warning)";
  const [lead, tail] = heldApprovalParts(held);
  // The text wraps INSIDE the chip, never past its background (B13). It
  // breaks first between the lead and the tail (the tail is an inline-block,
  // so it moves down whole), then inside either one, but only between short
  // word groups ("Waiting for" / "approval ·", "approve by" / "Oct 18," /
  // "2:58 PM ET"), so "ET" or a lone "·" is never orphaned. The old tail was
  // one nowrap run that spilled out of the chip at 390px, and a nowrap lead
  // spilled at 320px.
  const nowrapGroups = (groups: string[]) => groups.map((group, index) => <span key={index}>{index ? " " : ""}<span className="whitespace-nowrap">{group}</span></span>);
  const leadGroups = lead.split(/ (?=\S+ ·$)/);
  const tailGroups = tail.split(/ (?=[A-Z][a-z]{2} \d)| (?=\d{1,2}:\d{2})| (?=in time$)| (?=the schedule$)/);
  const text = (
    <span className="min-w-0">
      {nowrapGroups(leadGroups)}{" "}
      <span className="inline-block max-w-full">{nowrapGroups(tailGroups)}</span>
    </span>
  );
  if (plain) return <span data-testid={testId} className={`text-xs font-semibold leading-snug ${className}`} style={{ color: tone }}>{text}</span>;
  return (
    <span
      data-testid={testId}
      className={`inline-flex max-w-full items-start gap-1 rounded-md px-2 py-0.5 text-[10px] font-medium leading-snug ${className}`}
      style={{ color: tone, backgroundColor: `color-mix(in srgb, ${tone} 15%, transparent)` }}
    >
      <Clock aria-hidden="true" className="mt-px h-3 w-3 shrink-0" />
      {text}
    </span>
  );
}

/** Mixed/unknown outcomes never inherit a sibling's acceptance. */
export function swelloSubmissionLabel(targets: readonly Target[]): string {
  if (!targets.length || targets.some(target => !target.submissionStatus || !Object.hasOwn(COPY, target.submissionStatus))) return COPY.UNCONFIRMED.title;
  for (const state of ["UNCONFIRMED", "CONFIRMATION_REQUIRED", "REFUSED", "PENDING", "PENDING_CONFIRMATION", "ACCEPTED"] as const) {
    if (targets.some(target => target.submissionStatus === state)) return COPY[state].title;
  }
  return COPY.UNCONFIRMED.title;
}

type AttemptView = { pending: boolean; result: SwelloConfirmOutcome | null };
function ConfirmationControl({ action, onConfirm, attempt }: { action: SwelloConfirmationAction; onConfirm: Confirm; attempt?: AttemptView }) {
  const id = useId();
  const [checked, setChecked] = useState(false);
  const result = attempt?.result;
  const pending = attempt?.pending ?? false;
  const submit = async () => {
    if (!checked || attempt) return;
    await onConfirm(action);
  };
  if (result) {
    const status = typeof result === "string" ? result : result.status;
    if (typeof result !== "string" && status === "REFUSED") return <p role="status" className="mt-3 text-themed-muted">{refusedCopy(result)}</p>;
    return <p role="status" className="mt-3 text-themed-muted">{status === "RECEIPT_PENDING" ? "Schedule received; acceptance has not been verified." : status === "IN_PROGRESS" ? "Confirmation is being processed. Status will refresh without sending again." : "Scheduling is not confirmed. Status will refresh without sending again."}</p>;
  }
  return <div className="mt-3 space-y-3">
    <div className="flex items-start gap-2"><Checkbox id={id} checked={checked} disabled={pending} onCheckedChange={value => setChecked(value === true)} /><label htmlFor={id} className="min-w-0 text-xs leading-relaxed text-themed">I understand these warnings and want to schedule this post anyway.</label></div>
    <Button size="sm" disabled={!checked || pending} onClick={submit}>{pending ? "Confirming…" : "Confirm and schedule"}</Button>
  </div>;
}

/** Warning text is app-owned; action metadata remains only a server candidate. */
export function SwelloSubmissionStatus({ targets, onConfirm }: { targets: readonly Target[]; onConfirm?: Confirm }) {
  // Keep consumed attempts above target cards: reorder/removal or a temporary
  // missing descriptor must never offer another send for the same version.
  const consumed = useRef(new Set<string>());
  const [attempts, setAttempts] = useState<Record<string, AttemptView>>({});
  // F2: a refused confirm FAILS its target, so the page's refetch drops that
  // row (and its control). Remember the label so the refusal stays on screen.
  const labels = useRef(new Map<string, string | undefined>());
  for (const target of targets) if (target.confirmationAction) labels.current.set(`${target.confirmationAction.operationId}:${target.confirmationAction.expectedVersion}`, target.label);
  const confirm: Confirm = async action => {
    const key = `${action.operationId}:${action.expectedVersion}`;
    if (consumed.current.has(key) || !onConfirm) return "UNKNOWN";
    consumed.current.add(key);
    setAttempts(previous => ({ ...previous, [key]: { pending: true, result: null } }));
    let result: SwelloConfirmOutcome = "UNKNOWN";
    try { result = await onConfirm(action); } catch { /* Never resend uncertainty. */ }
    setAttempts(previous => ({ ...previous, [key]: { pending: false, result } }));
    return result;
  };
  const shownKeys = new Set(targets.flatMap(target => target.confirmationAction ? [`${target.confirmationAction.operationId}:${target.confirmationAction.expectedVersion}`] : []));
  const orphanRefusals = Object.entries(attempts).flatMap(([key, attempt]) => attempt.result && typeof attempt.result !== "string" && attempt.result.status === "REFUSED" && !shownKeys.has(key) ? [{ key, label: labels.current.get(key), copy: refusedCopy(attempt.result) }] : []);
  if (!targets.length && !orphanRefusals.length) return null;
  return (
    <div className="space-y-2" aria-label="Boosted posting status">
      <p className="text-xs font-medium text-themed-muted">Scheduling status</p>
      <div className="space-y-2">
        {orphanRefusals.map(refusal => (
          <div key={refusal.key} className="min-w-0 break-words rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-xs">
            <p className="font-medium text-themed">{refusal.label && <span>{refusal.label} · </span>}Not posted</p>
            <p role="status" className="mt-1 text-themed-muted">{refusal.copy}</p>
          </div>
        ))}
        {targets.map((target, index) => {
          const state = target.submissionStatus && Object.hasOwn(COPY, target.submissionStatus) ? target.submissionStatus : "UNCONFIRMED";
          const copy = COPY[state];
          const warnings = state === "CONFIRMATION_REQUIRED" ? normalizeConfirmationWarningCodes(target.confirmationWarningCodes) : null;
          return (
            <div key={index} className="min-w-0 break-words rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-xs">
              <p className="font-medium text-themed">{target.label && <span>{target.label} · </span>}{copy.title}</p>
              <p className="mt-1 text-themed-muted">{copy.detail}</p>
              {warnings && <ul aria-label="Scheduling warnings" className="mt-2 list-disc space-y-1 pl-4 text-themed-muted">{warnings.map(code => <li key={code}>{WARNING_COPY[code]}</li>)}</ul>}
              {warnings && target.confirmationAction && onConfirm && <ConfirmationControl key={`${target.confirmationAction.operationId}:${target.confirmationAction.expectedVersion}`} action={target.confirmationAction} onConfirm={confirm} attempt={attempts[`${target.confirmationAction.operationId}:${target.confirmationAction.expectedVersion}`]} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
