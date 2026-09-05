/**
 * ADMIN-EDITABLE CONTENT for the creator onboarding roadmap — the types, the
 * limits, and the tolerant parser. Client-safe: no Prisma, no server deps.
 *
 * ═══ WHAT IS EDITABLE, AND WHY THE REST IS NOT ═══════════════════════════════
 *
 * The creator roadmap is CODE (`lib/creator/onboarding-roadmap-shared.ts`), and
 * the editor roadmap is a database model with a CRUD screen. That asymmetry is
 * not an oversight anyone forgot to fix — the two things are not the same kind
 * of object:
 *
 *   · An EDITOR roadmap step is a task somebody ticks off. Its completion is a
 *     row a human writes. A step created from an admin form is therefore a
 *     complete, working step the moment it is saved.
 *
 *   · A CREATOR roadmap step is a PREDICATE OVER LIVE STATE. "Set up your
 *     campaign" is `campaignCount > 0`. "Connect your accounts" is a count of
 *     live `ConnectedAccount` rows. "Join the Ripple Discord" is a guild
 *     membership check against Discord's API, with its own fail-open handling.
 *     Those are queries, and a query cannot be typed into a form.
 *
 * So the split this module implements is:
 *
 *   EDITABLE (content)         title, description, href, mediaUrl, order, and
 *                              — for the steps that gate no route — optional/hidden.
 *   NOT EDITABLE (behaviour)   every `completed` predicate, and `NAV_RULES`.
 *   NOT CREATABLE              nothing. There is no "add step". A new step
 *                              would have no predicate, so it could never
 *                              complete, and every creator would be stuck
 *                              behind a checklist that cannot finish.
 *
 * ═══ WHY THE TOGGLES ARE ONE-DIRECTIONAL (READ THIS BEFORE WIDENING THEM) ════
 *
 * `optional` and `hidden` are typed as `?: true` — literally the value `true`,
 * never `false`. That is a TYPE-LEVEL safety property, not a stylistic choice:
 *
 *   · An override can only ever ADD optionality/hiding on top of what the code
 *     computed. It can never CLEAR a code-computed one.
 *   · The one producer of a code-computed `optional` is the Discord step's
 *     INDETERMINATE membership answer (our bot is down, Discord rate-limited
 *     us, Discord is unreachable). That is the fail-open valve that stops an
 *     outage from walling every new signup. Because `false` is not
 *     representable here, no admin edit — and no hand-written database row —
 *     can switch that valve off.
 *   · Same for `skipped`: the code sets it when a gate is not configured on
 *     this deployment. An override cannot un-skip a step nobody can complete.
 *
 * ═══ WHY NAV-GATED STEPS CANNOT BE TOGGLED AT ALL ═══════════════════════════
 *
 * `stepSatisfied` treats BOTH `skipped` and `optional` as satisfied, so marking
 * a step optional or hidden does not merely change a checklist — it UNLOCKS
 * every route `NAV_RULES` gates on that step. Making "campaign" optional from
 * an admin form would open the accounts surface to a creator with no UGC deal
 * to bind an account to.
 *
 * So the toggles are refused for any step named in `NAV_RULES`. That set is
 * DERIVED from the rule table itself (`CREATOR_ROADMAP_NAV_GATED_STEP_IDS` in
 * onboarding-roadmap-shared.ts), not hand-listed here — add a route lock later
 * and the corresponding step protects itself with no second edit. The
 * derivation has now paid for itself twice: "plan" (2026-08-27) and
 * "partner-call" (2026-09-01, owner: *"dont make this a step for onboarding"*)
 * both left the protected set the moment their step was deleted, with no edit
 * in this file.
 *
 * Today that leaves three toggleable steps ("publish", "inspiration" and
 * "editing", the last added 2026-09-04). That is the honest answer, not a bug:
 * the other three creator steps are load-bearing gates.
 */

import type { CreatorOnboardingStepId } from "@/lib/creator/onboarding-roadmap-shared";

/** Title cap. Roughly two lines on a 390px checklist row. */
export const CREATOR_ROADMAP_TITLE_MAX = 80;
/** Description cap. The card renders this at `text-xs` under the title. */
export const CREATOR_ROADMAP_DESCRIPTION_MAX = 300;
/** Href cap, matching the admin settings route's other URL fields. */
export const CREATOR_ROADMAP_HREF_MAX = 512;
/**
 * Lesson-id cap. A cuid is 25 chars; 128 is generous room for a future id
 * format while still refusing a blob someone pasted into the column by hand.
 */
export const CREATOR_ROADMAP_LESSON_ID_MAX = 128;

/**
 * HOW MANY LESSONS ONE STEP MAY CARRY. The id LENGTH was capped and the LIST
 * was not, so a blob with hundreds of ids became hundreds of `videos` entries
 * and hundreds of signed-URL calls on the creator dashboard's hot path. Admin
 * input, so this is a ceiling rather than a defence — but the ceiling is the
 * cheap half. Eight is already four times the two the owner asked for
 * (2026-09-05: *"have both the credits video and the boosted video under
 * that"*).
 */
export const CREATOR_ROADMAP_LESSONS_PER_STEP_MAX = 8;

/**
 * THE IMPLICIT CONTAINER for material uploaded straight onto a roadmap step.
 *
 * A `Lesson` needs a module, and a module needs a course, but an admin dropping
 * a video on "Connect your accounts" has no reason to know that. So
 * `POST /api/admin/creator-roadmap/material` finds-or-creates ONE course and
 * ONE module in the platform org under these names and puts every step's
 * material there. The course is left UNPUBLISHED: `resolveCreatorStepMedia`
 * scopes by platform org and lesson id and never reads `published`, so this
 * stays invisible to members while working perfectly on the roadmap.
 *
 * They live here rather than in the route because an App Router `route.ts` may
 * only export the HTTP verbs Next recognises — see
 * `app/__tests__/page-module-export-surface.test.ts`.
 */
export const ROADMAP_MATERIAL_COURSE_TITLE = "Creator roadmap material";
export const ROADMAP_MATERIAL_MODULE_TITLE = "Roadmap steps";

/**
 * The per-step overrides an admin may store. EVERY field is optional and
 * absence means "use the code default" — that is what makes reset possible
 * (delete the key) and what makes an untouched deployment byte-identical.
 */
export interface CreatorRoadmapStepOverride {
  title?: string;
  description?: string;
  /** The step's CTA destination. See `isSafeRoadmapHref` for what is accepted. */
  href?: string;
  /**
   * Optional instructional media (video, file, or link) shown on /roadmap.
   * http(s) only — never an in-app path, never javascript:/data:.
   */
  mediaUrl?: string;
  /**
   * Show the step but stop enforcing it. `true` ONLY — see the module header.
   * Ignored entirely for a step named in `NAV_RULES`.
   */
  optional?: true;
  /**
   * Hide the step from the checklist. `true` ONLY. Ignored entirely for a step
   * named in `NAV_RULES` — hiding a gating step would unlock its routes.
   */
  hidden?: true;
  /**
   * MATERIAL FOR THIS STEP — a `Lesson` from Ripple's own platform-org library.
   *
   * Owner 2026-08-15: *"I should be able to attach videos and stuff to the
   * different parts of the flow"*, then: *"for roadmap items it should be able
   * to hold videos, files, links, ect"*.
   *
   * A `Lesson` already holds a video, a PDF, notes, outbound links, and
   * library attachments. Persist the id only — existence and ownership are
   * checked at resolution time (`resolveCreatorStepMedia` scopes to the
   * platform org). A missing or foreign id renders as no material.
   *
   * Not a completion signal on its own — see `lessonIds` below, which is what
   * the builder actually reads.
   *
   * ⛳ KEPT, AND STILL WRITTEN BY NOTHING NEW. It is the ONE-LESSON spelling of
   * `lessonIds`, and every stored blob written before 2026-09-05 uses it. Read
   * both through {@link stepLessonIds} and never directly, so there is one
   * answer to "what does this step play" and not two.
   */
  lessonId?: string;
  /**
   * THE STEP'S LESSONS, IN THE ORDER THE CREATOR MUST WATCH THEM.
   *
   * Owner, 2026-09-05, on the "Set up your UGC deal" row: *"this is boosted vs
   * normal posting video theres another video on how to set up ugc deals thats
   * what I was thinking to have, but you can have both videos here"*.
   *
   * ⚠️ ORDER IS BEHAVIOUR, NOT PRESENTATION. The second lesson is LOCKED until
   * the first is finished, and the step's video requirement is met only when
   * every required lesson has been reached the end of. So a reorder in the
   * admin picker changes what a creator has to do next, which is why this is a
   * list and not a set.
   */
  lessonIds?: string[];
}

/**
 * THE ONE READER OF BOTH LESSON FIELDS — ordered, de-duped, possibly empty.
 *
 * `lessonIds` wins when it is present; otherwise the legacy single `lessonId`
 * is read as a one-element list. Nothing else in the repo may look at either
 * field directly: two readers is how a step comes to play one video and gate on
 * another.
 */
export function stepLessonIds(
  override: CreatorRoadmapStepOverride | undefined,
): string[] {
  if (override?.lessonIds && override.lessonIds.length > 0) return override.lessonIds;
  return typeof override?.lessonId === "string" && override.lessonId.length > 0
    ? [override.lessonId]
    : [];
}

export interface CreatorRoadmapOverrides {
  /**
   * Display order, by step id. Unknown ids are dropped and any step the order
   * omits is appended in CODE order, so this survives a step being added to or
   * removed from the code definition without stranding it.
   */
  order?: string[];
  steps?: Record<string, CreatorRoadmapStepOverride>;
  /**
   * WHICH FEATURES ARE GATED BEHIND WHICH STEPS (owner 2026-08-15: *"on the
   * creator roadmap I should be able to put features that are gated until
   * certain tasks are complete"*).
   *
   * Route pathname → the step ids that must be satisfied before a creator may
   * reach it. An entry REPLACES the code rule for that route; an empty array
   * means "no longer gated"; a route with no entry keeps its code default. So
   * an empty `navRules` is today's behaviour exactly.
   *
   * ⚠️ THIS IS THE ONE PIECE OF BEHAVIOUR AN ADMIN CAN CHANGE, AND IT IS THE
   * DANGEROUS ONE. A bad mapping locks every creator out of the product at
   * once, instantly, with no deploy to roll back. It is admissible only
   * because it is validated before it is stored AND again when it is read —
   * see `validateCreatorNavRules` in onboarding-roadmap-shared.ts for the
   * three refusals (ungateable route, unknown step, cycle) and why acyclicity
   * is what actually prevents a lockout.
   *
   * ⚠️ IT STILL DOES NOT INVENT STEPS OR DECIDE WHEN ONE IS DONE. Admin picks
   * WHICH existing steps gate WHICH routes. Every predicate stays in code.
   */
  navRules?: Record<string, string[]>;
  /**
   * STEPS WHOSE ATTACHED VIDEO IS A REFERENCE, NOT HOMEWORK — by step id.
   *
   * Owner, 2026-09-04: *"Make it mandatory for them to watch it."* So the
   * DEFAULT for an attached lesson is REQUIRED, and this list is the admin's
   * escape hatch for the odd step where the video is a nice-to-have. A step id
   * that is not here, or that has no `lessonId` at all, is untouched.
   *
   * ⛳ A TOP-LEVEL LIST RATHER THAN A PER-STEP FIELD, and that is a real
   * constraint, not a preference. `CreatorRoadmapStepOverride` is written
   * through one generic setter (`withStepField` in the admin tab) whose value
   * type is `string | true | undefined`; every field on that interface is a
   * string except the two true-only toggles, and a third value type there makes
   * that setter uninferrable. `navRules` is already a top-level map keyed by
   * something other than a step field, so this shape has precedent.
   *
   * Only the NON-DEFAULT is ever stored — the same "one meaningful value"
   * convention `optional` and `hidden` use — so an untouched deployment holds
   * nothing here and every attached video is mandatory.
   */
  optionalVideoSteps?: string[];
}

/**
 * A roadmap href is rendered straight into an `href` a creator clicks, so the
 * accepted set is narrow: an in-app path starting with a single "/" (never
 * "//", which the browser reads as protocol-relative and sends off-site), or an
 * absolute http(s) URL. Everything else — `javascript:`, `data:`, a bare word —
 * is refused. Checked on write AND on read, because the column is also
 * reachable by a direct database edit.
 */
export function isSafeRoadmapHref(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const v = raw.trim();
  if (v.length === 0 || v.length > CREATOR_ROADMAP_HREF_MAX) return false;
  if (v.startsWith("//")) return false;
  if (v.startsWith("/")) return true;
  let parsed: URL;
  try {
    parsed = new URL(v);
  } catch {
    return false;
  }
  return parsed.protocol === "https:" || parsed.protocol === "http:";
}

/**
 * Media is shown as an embed or a download link. Only absolute http(s) is
 * accepted — an in-app path would render as a broken video, and javascript:/
 * data: are the same XSS surface `isSafeRoadmapHref` already refuses.
 */
export function isSafeRoadmapMediaUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const v = raw.trim();
  if (v.length === 0 || v.length > CREATOR_ROADMAP_HREF_MAX) return false;
  if (v.startsWith("/") || v.startsWith("//")) return false;
  let parsed: URL;
  try {
    parsed = new URL(v);
  } catch {
    return false;
  }
  return parsed.protocol === "https:" || parsed.protocol === "http:";
}

/** Trim, cap, and refuse an empty result — an empty string is a reset, not copy. */
function text(raw: unknown, max: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const v = raw.trim().slice(0, max).trim();
  return v.length > 0 ? v : undefined;
}

/** `true` and nothing else. `false`, 0, "no" and friends all mean "no override". */
function onlyTrue(raw: unknown): true | undefined {
  return raw === true ? true : undefined;
}

/**
 * Turn an arbitrary `Json` value into overrides we are willing to apply.
 *
 * TOLERANT BY DESIGN, and the tolerance is the point: this column is `Json`, so
 * a hand-edited row, a half-written migration or a future shape change can put
 * anything here. Every unrecognised or malformed piece is DROPPED rather than
 * throwing, because the fallback for a dropped piece is the code default — i.e.
 * exactly today's roadmap. The failure mode of a bad blob must be "the owner's
 * copy edit did not take", never "the creator dashboard 500s".
 *
 * Returns a NEW object with only known, validated keys. Step ids are NOT checked
 * here (this module has no runtime list of them); the applier drops ids it
 * cannot find in the built steps, which is the same check done later and
 * against the real source of truth.
 */
export function parseCreatorRoadmapOverrides(raw: unknown): CreatorRoadmapOverrides {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const input = raw as Record<string, unknown>;
  const out: CreatorRoadmapOverrides = {};

  if (Array.isArray(input.order)) {
    const order = input.order.filter((id): id is string => typeof id === "string" && id.length > 0);
    if (order.length > 0) out.order = order;
  }

  const rawSteps = input.steps;
  if (typeof rawSteps === "object" && rawSteps !== null && !Array.isArray(rawSteps)) {
    const steps: Record<string, CreatorRoadmapStepOverride> = {};
    for (const [id, value] of Object.entries(rawSteps as Record<string, unknown>)) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
      const v = value as Record<string, unknown>;
      const step: CreatorRoadmapStepOverride = {};
      const title = text(v.title, CREATOR_ROADMAP_TITLE_MAX);
      if (title) step.title = title;
      const description = text(v.description, CREATOR_ROADMAP_DESCRIPTION_MAX);
      if (description) step.description = description;
      if (isSafeRoadmapHref(v.href)) step.href = (v.href as string).trim();
      if (isSafeRoadmapMediaUrl(v.mediaUrl)) step.mediaUrl = (v.mediaUrl as string).trim();
      const optional = onlyTrue(v.optional);
      if (optional) step.optional = optional;
      const hidden = onlyTrue(v.hidden);
      if (hidden) step.hidden = hidden;
      // Shape only — a non-empty, sanely-short string. EXISTENCE and OWNERSHIP
      // are checked where the database is, in `resolveCreatorStepMedia`.
      const lessonId = text(v.lessonId, CREATOR_ROADMAP_LESSON_ID_MAX);
      if (lessonId) step.lessonId = lessonId;
      // ORDER-STABLE AND DE-DUPED. A repeated id would give the step two rows
      // for one lesson, the second of which could never unlock (it waits on
      // itself). Shape only, same as `lessonId`: existence and ownership are
      // checked where the database is.
      if (Array.isArray(v.lessonIds)) {
        const seen = new Set<string>();
        const ids: string[] = [];
        for (const raw of v.lessonIds) {
          const id = text(raw, CREATOR_ROADMAP_LESSON_ID_MAX);
          if (!id || seen.has(id)) continue;
          seen.add(id);
          ids.push(id);
          if (ids.length >= CREATOR_ROADMAP_LESSONS_PER_STEP_MAX) break;
        }
        if (ids.length > 0) step.lessonIds = ids;
      }
      // An entry with no surviving field is not an override — drop it, so a
      // saved-then-fully-reset step leaves no residue in the stored blob.
      if (Object.keys(step).length > 0) steps[id] = step;
    }
    if (Object.keys(steps).length > 0) out.steps = steps;
  }

  // Shape only: non-empty strings, de-duped, order-stable. An id for a step
  // that does not exist is inert — the builder looks this list up BY step, so a
  // stale id simply never matches.
  if (Array.isArray(input.optionalVideoSteps)) {
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const id of input.optionalVideoSteps) {
      if (typeof id !== "string" || id.length === 0 || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    if (ids.length > 0) out.optionalVideoSteps = ids;
  }

  const rawRules = input.navRules;
  if (typeof rawRules === "object" && rawRules !== null && !Array.isArray(rawRules)) {
    const rules: Record<string, string[]> = {};
    for (const [route, value] of Object.entries(rawRules as Record<string, unknown>)) {
      if (!isSafeRoadmapHref(route)) continue;
      if (!Array.isArray(value)) continue;
      // De-duped and order-stable. Order matters downstream: `navLockStep`
      // returns the FIRST unmet prerequisite, so the creator is told about the
      // earliest thing they can act on.
      const seen = new Set<string>();
      const ids: string[] = [];
      for (const id of value) {
        if (typeof id !== "string" || id.length === 0 || seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
      }
      // An EMPTY array is meaningful and must survive: it is how an admin says
      // "this route is no longer gated", which is different from "no entry".
      rules[route.trim()] = ids;
    }
    if (Object.keys(rules).length > 0) out.navRules = rules;
  }

  return out;
}

/** Recursively sort object keys so two equal values serialise identically. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== "object" || value === null) return value;
  const input = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(input)
      .sort()
      .map((k) => [k, sortKeys(input[k])]),
  );
}

/**
 * A stable string identifying the MEANING of an override blob — the optimistic
 * concurrency token for the admin write path.
 *
 * The blob is replaced WHOLE (that is the only way an absent key can mean
 * "reset"), which means a save is only as trustworthy as the read it was built
 * on. The admin tab sends back the blob it read; the server fingerprints that
 * and the current stored value and refuses the write when they differ. So a
 * save built on a FAILED read, or on a tab opened before someone else saved,
 * is caught instead of silently winning.
 *
 * ⚠️ IT COMPARES MEANING, NOT BYTES, and that is load-bearing. Both sides go
 * through `parseCreatorRoadmapOverrides` first and then get their keys sorted,
 * so a round trip that reorders keys or carries junk the parser drops does NOT
 * raise a false conflict. A concurrency check that cries wolf gets worked
 * around, and then it is protecting nothing.
 */
export function creatorRoadmapOverridesFingerprint(raw: unknown): string {
  return JSON.stringify(sortKeys(parseCreatorRoadmapOverrides(raw)));
}

/** Narrow helper for surfaces that only care about one step's override. */
export function stepOverride(
  overrides: CreatorRoadmapOverrides | undefined,
  id: CreatorOnboardingStepId,
): CreatorRoadmapStepOverride | undefined {
  return overrides?.steps?.[id];
}
