import { planRefusalAction, PLAN_UPGRADE_ACTION, type PlanRefusalAction } from "@/lib/plan/refusal-action";

export type EditorSubmitRefusal = {
  message: string;
  action: PlanRefusalAction | null;
  buyCredits: boolean;
  discarded: boolean;
  invalidFiles: boolean;
};

/** Only these explicit application refusals prove staged bytes were discarded.
 * A timeout, malformed response, or provider failure may hide a committed job. */
export function editorSubmitRefusal(body: unknown): EditorSubmitRefusal {
  const value = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const reason = value.reason;
  const plan = reason === "PLAN_NOT_ELIGIBLE" || reason === "TRIAL_EDIT_LIMIT";
  const action = planRefusalAction(value) ?? (plan ? PLAN_UPGRADE_ACTION : null);
  return {
    message: typeof value.error === "string" ? value.error : "The editing request could not be confirmed. Retry to check the same request.",
    action,
    buyCredits: (reason === "MONTHLY_EDIT_LIMIT" || reason === "INSUFFICIENT_CREDITS") && !action,
    discarded: plan || reason === "MONTHLY_EDIT_LIMIT" || reason === "INSUFFICIENT_CREDITS",
    invalidFiles: ["INVALID_ASSET_PATH", "UPLOAD_NOT_FOUND", "UNSUPPORTED_TYPE", "FILE_TOO_LARGE", "REQUEST_TOO_LARGE"].includes(String(reason)),
  };
}
