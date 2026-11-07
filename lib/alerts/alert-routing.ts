/**
 * Discord alert routing — the pure resolver + catalog (Phase 2).
 *
 * Phase 1 (#585) added `CampaignMessaging.alertRouting Json?` — an unused
 * per-alert-type routing config. This module is its single source of truth:
 * the routable alert-type list, their group + labels, the createNotification
 * `type` → routable-alert-type map, and the deterministic resolver that turns a
 * stored (possibly null/garbage) JSON blob into a safe `{ autoPing, target }`.
 *
 * Shape stored on `alertRouting`:
 *   { "<alertType>": { autoPing: boolean, target: "wins" | "creators" | "<channelId>" } }
 *
 * DEFAULT BEHAVIOUR (critical): a null / absent / malformed config resolves to
 * `autoPing: false` with a sensible pre-filled target (WINS → "wins",
 * creator-directed → "creators"). So merely connecting Discord changes NOTHING
 * until the org flips a toggle on — it "keeps today's behaviour" (the schema
 * comment's contract) — while the UI can still show the intended target.
 * Missing weekly-goal milestone entries inherit the weekly-goal-due setting.
 *
 * MONEY-FREE by construction: this module only ever decides WHERE an alert goes
 * and WHETHER to auto-send. It never touches pay/earnings data.
 */

/** WINS alert types — celebrations that route to a shared "Wins" channel. */
export const WINS_ALERT_TYPES = ["view-milestone", "viral-velocity"] as const;

/** Creator-directed alert types — route to each creator's own channel. */
export const CREATOR_ALERT_TYPES = [
  "roadmap-due",
  "roadmap-overdue",
  "todo-due",
  "todo-overdue",
  "weekly-goal-start",
  "weekly-goal-halfway",
  "weekly-goal-day-before",
  "weekly-goal-due",
  "weekly-goal-overdue",
  "campaign-pay-changed",
  "campaign-retired",
] as const;

export type WinsAlertType = (typeof WINS_ALERT_TYPES)[number];
export type CreatorAlertType = (typeof CREATOR_ALERT_TYPES)[number];
export type RoutableAlertType = WinsAlertType | CreatorAlertType;

/** Every routable alert type (wins first, then creator-directed). */
export const ROUTABLE_ALERT_TYPES: readonly RoutableAlertType[] = [
  ...WINS_ALERT_TYPES,
  ...CREATOR_ALERT_TYPES,
];

/** A type's group — determines its DEFAULT target + the UI section it renders in. */
export type AlertGroup = "wins" | "creators";

const WINS_SET: ReadonlySet<string> = new Set(WINS_ALERT_TYPES);
const CREATOR_SET: ReadonlySet<string> = new Set(CREATOR_ALERT_TYPES);

/** Group lookup for a routable type (or null when the type isn't routable). */
export function alertGroup(alertType: string): AlertGroup | null {
  if (WINS_SET.has(alertType)) return "wins";
  if (CREATOR_SET.has(alertType)) return "creators";
  return null;
}

/**
 * A routing target: the shared Wins channel ("wins"), each creator's own
 * channel ("creators"), or a specific channel id (any other non-empty string).
 */
export type AlertTarget = "wins" | "creators" | (string & {});

/** The resolved routing decision for one alert type. */
export interface AlertRouteConfig {
  /** When false, NOTHING is auto-sent for this type (the safe default). */
  readonly autoPing: boolean;
  /** Where an auto-ping goes when `autoPing` is true. */
  readonly target: AlertTarget;
}

/** Human-facing label per routable type (UI matrix rows). */
export const ALERT_TYPE_LABEL: Record<RoutableAlertType, string> = {
  "view-milestone": "View milestone hit",
  "viral-velocity": "Viral post (fast traction)",
  "roadmap-due": "Roadmap step due",
  "roadmap-overdue": "Roadmap step overdue",
  "todo-due": "To-do due",
  "todo-overdue": "To-do overdue",
  "weekly-goal-start": "Weekly goal set",
  "weekly-goal-halfway": "Weekly goal halfway",
  "weekly-goal-day-before": "Weekly goal due tomorrow",
  "weekly-goal-due": "Weekly goal due",
  "weekly-goal-overdue": "Weekly goal overdue",
  "campaign-pay-changed": "UGC Deal pay changed",
  "campaign-retired": "UGC Deal retired",
};

/** The pre-filled default target for a type's group. */
export function defaultTargetFor(alertType: RoutableAlertType): AlertTarget {
  return alertGroup(alertType) === "wins" ? "wins" : "creators";
}

/**
 * Resolve the routing decision for `alertType` from a stored `alertRouting`
 * blob. Returns null ONLY when `alertType` isn't routable at all; otherwise it
 * always returns a config (defaults baked in) so a null/garbage blob still
 * routes sensibly.
 *
 * Defensive against arbitrary JSON: a non-object blob, a missing key, or a
 * malformed entry all fall back to `{ autoPing: false, target: <default> }`.
 * Exception: missing weekly-goal milestone keys inherit weekly-goal-due.
 * A result auto-pings ONLY when the entry has BOTH a literal `autoPing: true`
 * (never truthy-coerced) AND a valid non-empty string `target` — an
 * `autoPing:true` entry with a missing/invalid target is malformed and sends
 * NOTHING (falls back to the safe base), so a garbage config can never
 * auto-send.
 */
export function resolveAlertTarget(
  alertRouting: unknown,
  alertType: string,
): AlertRouteConfig | null {
  if (alertGroup(alertType) === null) return null;
  const routable = alertType as RoutableAlertType;
  const base: AlertRouteConfig = {
    autoPing: false,
    target: defaultTargetFor(routable),
  };

  if (
    alertRouting === null ||
    typeof alertRouting !== "object" ||
    Array.isArray(alertRouting)
  ) {
    return base;
  }

  const raw = (alertRouting as Record<string, unknown>)[alertType];
  // Orgs that already enabled goal pings inherit the new milestones without a
  // data migration. Each can be switched off independently; even a malformed
  // explicit entry wins over inheritance and resolves through the safe base.
  if (raw === undefined && (
    alertType === "weekly-goal-start" ||
    alertType === "weekly-goal-halfway" ||
    alertType === "weekly-goal-day-before"
  )) {
    return resolveAlertTarget(alertRouting, "weekly-goal-due");
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return base;
  }

  const entry = raw as Record<string, unknown>;
  // A MALFORMED entry must send NOTHING (safe base, autoPing:false). Malformed =
  // `autoPing` is not literally `true` (no truthy coercion), OR `target` is
  // missing / not a non-empty string. Previously an `autoPing:true` entry with a
  // bad target still auto-sent to the DEFAULT target — a garbage config could
  // therefore auto-send. Now any such entry falls back to the safe base.
  const hasValidTarget =
    typeof entry.target === "string" && entry.target.trim().length > 0;
  if (entry.autoPing !== true || !hasValidTarget) {
    return base;
  }

  return { autoPing: true, target: (entry.target as string).trim() as AlertTarget };
}

/**
 * Map a `createNotification` `type` (the #570 creator-alert triggers) to its
 * routable creator alert type. Returns null for anything that isn't a
 * creator-directed routable alert (so the notification hot path does ZERO extra
 * work for the common cases). WINS types (view-milestone) are routed at their
 * own emit sites, NOT here.
 */
export const NOTIFICATION_TYPE_TO_ALERT: Readonly<
  Record<string, CreatorAlertType>
> = {
  ROADMAP_STEP_DUE: "roadmap-due",
  ROADMAP_STEP_OVERDUE: "roadmap-overdue",
  TODO_DUE: "todo-due",
  TODO_OVERDUE: "todo-overdue",
  WEEKLY_GOAL_START: "weekly-goal-start",
  WEEKLY_GOAL_HALFWAY: "weekly-goal-halfway",
  WEEKLY_GOAL_DAY_BEFORE: "weekly-goal-day-before",
  WEEKLY_GOAL_DUE: "weekly-goal-due",
  WEEKLY_GOAL_OVERDUE: "weekly-goal-overdue",
  CAMPAIGN_PAY_UPDATED: "campaign-pay-changed",
  CAMPAIGN_RETIRED: "campaign-retired",
};

/** Look up the creator alert type for a notification `type` (null if none). */
export function creatorAlertTypeForNotification(
  notificationType: string,
): CreatorAlertType | null {
  return NOTIFICATION_TYPE_TO_ALERT[notificationType] ?? null;
}

/**
 * Build a full routing map (every routable type present, defaults filled in)
 * for the UI matrix — merges stored overrides over the defaults so the client
 * always renders a complete, editable grid.
 */
export function buildRoutingMatrix(
  alertRouting: unknown,
): Record<RoutableAlertType, AlertRouteConfig> {
  const out = {} as Record<RoutableAlertType, AlertRouteConfig>;
  for (const type of ROUTABLE_ALERT_TYPES) {
    // resolveAlertTarget never returns null for a routable type.
    out[type] = resolveAlertTarget(alertRouting, type) as AlertRouteConfig;
  }
  return out;
}
