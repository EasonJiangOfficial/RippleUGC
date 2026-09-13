"use client";
import { useId, useRef, useState } from "react";
import { Checkbox } from "@/components/shadcn/checkbox";
import { Button } from "@/components/shadcn/button";
import type { SwelloSubmissionState } from "@/lib/swello/target-schedule";
import { normalizeConfirmationWarningCodes } from "@/lib/swello/confirmation-warning-codes";

export type SwelloConfirmationAction = { operationId: string; expectedVersion: number };
type Confirm = (action: SwelloConfirmationAction) => Promise<string>;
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

/** Mixed/unknown outcomes never inherit a sibling's acceptance. */
export function swelloSubmissionLabel(targets: readonly Target[]): string {
  if (!targets.length || targets.some(target => !target.submissionStatus || !Object.hasOwn(COPY, target.submissionStatus))) return COPY.UNCONFIRMED.title;
  for (const state of ["UNCONFIRMED", "CONFIRMATION_REQUIRED", "REFUSED", "PENDING", "PENDING_CONFIRMATION", "ACCEPTED"] as const) {
    if (targets.some(target => target.submissionStatus === state)) return COPY[state].title;
  }
  return COPY.UNCONFIRMED.title;
}

type AttemptView = { pending: boolean; result: string | null };
function ConfirmationControl({ action, onConfirm, attempt }: { action: SwelloConfirmationAction; onConfirm: Confirm; attempt?: AttemptView }) {
  const id = useId();
  const [checked, setChecked] = useState(false);
  const result = attempt?.result;
  const pending = attempt?.pending ?? false;
  const submit = async () => {
    if (!checked || attempt) return;
    await onConfirm(action);
  };
  if (result) return <p role="status" className="mt-3 text-themed-muted">{result === "RECEIPT_PENDING" ? "Schedule received; acceptance has not been verified." : result === "IN_PROGRESS" ? "Confirmation is being processed. Status will refresh without sending again." : "Scheduling is not confirmed. Status will refresh without sending again."}</p>;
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
  const confirm: Confirm = async action => {
    const key = `${action.operationId}:${action.expectedVersion}`;
    if (consumed.current.has(key) || !onConfirm) return "UNKNOWN";
    consumed.current.add(key);
    setAttempts(previous => ({ ...previous, [key]: { pending: true, result: null } }));
    let result = "UNKNOWN";
    try { result = await onConfirm(action); } catch { /* Never resend uncertainty. */ }
    setAttempts(previous => ({ ...previous, [key]: { pending: false, result } }));
    return result;
  };
  if (!targets.length) return null;
  return (
    <div className="space-y-2" aria-label="Boosted posting status">
      <p className="text-xs font-medium text-themed-muted">Scheduling status</p>
      <div className="space-y-2">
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
