/**
 * Client-safe creator onboarding roadmap helpers (no Prisma / plan server deps).
 */
import { ACCOUNTS_SURFACE_PATH, ACCOUNTS_SURFACE_PATHNAME } from "@/lib/accounts-surface";
// ⛳ `PARTNER_CALL_STEP_TITLE` is NO LONGER IMPORTED HERE (2026-09-01) — the
// roadmap step it titled is gone. The constant itself is untouched and still
// has three live consumers (PartnerCallCard, the deal wizard's StepPartnerCall,
// create-wizard-core); only the checklist stopped using it.
// `PARTNER_CALL_SURFACE_PATH` stays, because the booking surface must remain
// UNGATEABLE — see `CREATOR_UNGATEABLE_PATHS`.
import { PARTNER_CALL_SURFACE_PATH } from "@/lib/creator/partner-call";
// ⛳ ONE PREDICATE AND ONE LITERAL FOR THE EDITING DESTINATION, SHARED WITH THE
// SIDEBAR ROW AND THE PAGE GUARD. `lib/editor/lite-editing-lock.ts` is a leaf
// (no Prisma, no next/*) for exactly this reason — it is already read by a
// client component and a server guard. Re-deriving "does this plan include
// editing?" here would be the second opinion that lets the checklist offer a
// step the page then redirects away from.
import {
  isLiteEditingLocked,
  LITE_EDITING_NAV_HREF,
} from "@/lib/editor/lite-editing-lock";
// THE SAME RULE, FROM THE SAME PLACE, for the credits step. `lib/credits/plans.ts`
// is the one module that answers "is this plan inside the credit system", and it
// is client-safe by construction (its only imports are `import type`). Writing
// `plan === "PRO" || plan === "MAX"` here instead would be a second opinion that
// silently disagrees the day a tier is added or ULTRA is migrated.
import { isCreditMeteredPlan } from "@/lib/credits/plans";
// TYPE-ONLY, and it has to stay that way: the overrides module imports
// `CreatorOnboardingStepId` back from here, so a runtime import in either
// direction would be a module cycle. `import type` is erased at compile time,
// so this pair is a type-level cycle only — which is legal and free.
import type { CreatorRoadmapOverrides } from "@/lib/creator/onboarding-roadmap-overrides";
// ⛳ THE ONE READER OF BOTH LESSON FIELDS. A runtime import, unlike the type
// above, and safe in that direction: the overrides module imports only a TYPE
// back from here, so nothing is evaluated in a cycle.
import { stepLessonIds } from "@/lib/creator/onboarding-roadmap-overrides";

/**
 * The `watchedAt` a lesson reports when the row says it is watched but carries
 * no instant (a legacy row with a null `videoWatchedAt`, which is possible only
 * if the stamp was cleared by hand). Every reader asks `!== null`; nothing
 * renders the value, so a sentinel beats widening the type to `boolean | null`
 * across four surfaces.
 */
const WATCHED_WITHOUT_STAMP = "1970-01-01T00:00:00.000Z";

/**
 * Where the Discord connection card is mounted. Declared here rather than
 * imported from `lib/discord/link-status.ts` because that module owns the
 * OAuth START path (an API route), and the two are not interchangeable: one is
 * a page a creator can land on, the other immediately redirects to
 * discord.com. Both point at the same feature; only this one is a destination.
 */
export const DISCORD_SETTINGS_PATH = "/settings";

/**
 * The creator roadmap's own page (app/roadmap/page.tsx) — the permanent home
 * the checklist did not have. Sidebar, CREATOR_UNGATEABLE_PATHS, and
 * middleware all share this literal.
 */
export const CREATOR_ROADMAP_PATH = "/roadmap";

/**
 * m:ss, or h:mm:ss past an hour.
 *
 * ⛳ THERE IS NO COURSE PAGE. `CREATOR_ROADMAP_COURSE_PATH` and
 * `creatorRoadmapCourseHref` stood here until 2026-09-05. Owner: *"cancel this
 * course thing, revert it to the video in the onbaridng"*, then *"revert the
 * row"*. The lessons play in the roadmap step row again, so a second
 * destination — and the two entries it needed in `CREATOR_UNGATEABLE_PATHS`
 * and `CREATOR_ONBOARDING_BOUNCE_EXEMPT` — buys nothing.
 *
 * This lives here rather than in a component because two surfaces print a
 * lesson length — `CreatorStepVideo`'s row and `CreatorStepMediaBlock` — and
 * two copies is how they come to disagree about what 61 seconds looks like.
 */
export function formatLessonDuration(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, "0") : String(minutes);
  return `${hours > 0 ? `${hours}:` : ""}${mm}:${String(seconds).padStart(2, "0")}`;
}

// ═══ THE POSTING AND PLANNING SURFACE KEYS ══════════════════════════════════
// `NAV_RULES` lookup is EXACT-STRING, so the Auto Poster's two feature tabs are
// separate keys from the page that hosts them. That split is the whole reason
// the gate can bite without locking anyone out: `ACCOUNTS_SURFACE_PATHNAME`
// ("/posts/create") is in `CREATOR_UNGATEABLE_PATHS` — it is the doorway every
// creator lands on and the only place they can CONNECT an account — while
// these two keys are the FEATURES behind it. Same mechanism, same file, as
// `ACCOUNTS_SURFACE_PATH` ("/posts/create?accounts=1").
//
// Built from `ACCOUNTS_SURFACE_PATHNAME` rather than typed out so a future
// repoint of the Auto Poster moves all three together.

/** The composer tab — "posting". Also the `publish` step's own href. */
export const POSTING_SURFACE_PATH = `${ACCOUNTS_SURFACE_PATHNAME}?tab=new`;

/** The planner tab — "planning". Also the `plan` step's own href. */
export const PLANNING_SURFACE_PATH = `${ACCOUNTS_SURFACE_PATHNAME}?tab=planner`;

/**
 * The UGC Deals tab, and the `campaign` step's own href.
 *
 * ⛳ IT MUST SHARE `ACCOUNTS_SURFACE_PATHNAME`, AND THAT IS THE WHOLE POINT.
 * Owner, 2026-08-27: *"when I click ugc attach ugc deal it should go to
 * auotposter page but if the ugc campaign isnt created, auto poster and planner
 * should be greyed out"* — reported as *"when I click autoposting it goes back
 * to onboarding for some reason"*.
 *
 * This step used to point at `/campaigns`. `creatorOnboardingBounce` leaves a
 * creator alone only on `CREATOR_ROADMAP_PATH`, on the bounce-exempt list, or on
 * the pathname their OUTSTANDING step points at — and `/posts/create` is
 * deliberately NOT on the exempt list (see the filter that removes
 * `ACCOUNTS_SURFACE_PATHNAME` from `CREATOR_ONBOARDING_BOUNCE_EXEMPT`). So while
 * `campaign` was outstanding and pointed somewhere else, Auto Poster bounced
 * straight back to the roadmap and the creator could not reach the page that
 * CREATES the deal.
 *
 * Pointing the step here makes Auto Poster the outstanding step's own pathname,
 * so the existing exemption admits it with no new special case. The posting and
 * planner TABS stay gated on this same step, which is the "greyed out" half of
 * the owner's sentence: the door opens, the two features behind it do not.
 */
export const DEALS_SURFACE_PATH = `${ACCOUNTS_SURFACE_PATHNAME}?tab=campaigns`;

export type CreatorOnboardingStepId =
  // Owner directive 2026-08-08: "when they create a new account, force them to
  // join the discord". Re-stated 2026-08-31: *"for creator onboarding make sure
  // joining discord is the first step"*. FIRST in this union, and FIRST is what
  // a creator actually gets: `nextStep` is the first non-skipped, non-optional,
  // incomplete step, and `creatorOnboardingBounce` lands every unfinished
  // creator on CREATOR_ROADMAP_PATH — so an un-joined creator opens onboarding
  // with this step outstanding at the top.
  //
  // ⚠️ SKIPPED ONLY WHEN THE MEMBERSHIP CHECK IS UNCONFIGURED — the gate is
  // `signals.discordJoinConfigured` (`isDiscordJoinConfigured()`:
  // DISCORD_BOT_TOKEN + DISCORD_COMMUNITY_GUILD_ID). That is what keeps a
  // deployment with no Discord from locking every new creator behind a step
  // nobody there can complete, and it is the ONE reason this step ever hides.
  //
  // ⛔ NOT `discordLinkConfigured`. That signal has been accepted-and-ignored
  // since 2026-08-14 (see its docblock) — it asked "can they START the OAuth
  // link?", which is the wrong question for a step that promises a channel in a
  // guild. This comment named it, and also claimed "today NO environment
  // configures it", until 2026-08-31: both were stale. Local dev and any
  // deployment with a bot token and a guild id configure the REAL gate, where
  // `isDiscordJoinConfigured()` returns true and this step applies.
  | "discord"
  // Owner, 2026-09-05, handing the seven step videos over: *"these are the
  // videos you need to attach to the onboarding items, use the names of the
  // files to figure out what to attach, you might need to make more steps on
  // onboarding for some of these"*. `credits.mp4` was one of the files and had
  // no step to hang on, so this is that step.
  //
  // ⛳ SECOND IN THE UNION SINCE 2026-09-05, AND THE MOVE IS THE RULING.
  // Owner, walking their own onboarding and pointing at this row: *"For this
  // step rename it to How boosted versus normal UGC deals and credits work:
  // have both the credits video and the boosted video under that. Move this
  // step above the campaign creation thing."* It stood between `editing` and
  // `finances` until then. It teaches what a UGC deal IS before the checklist
  // asks the creator to set one up, so it has to come first.
  //
  // ⛔ AND IT IS NO LONGER PLAN-KEYED. It was `skipped` on every plan outside
  // the credit system (owner spec Q8: *"LITE isn't credit-metered at all"*),
  // which was right while the step was only about credits. It now also carries
  // the boosted-versus-normal lesson, which is plan-neutral and is the SECOND
  // thing every creator meets — skipping the step would hide that video from
  // LITE entirely. So the step applies to every plan and only its COMPLETION
  // predicate is plan-keyed: see the draft in `buildCreatorOnboardingRoadmap`.
  //
  // ⛳ IT GATES NO ROUTE. `NAV_RULES` names only "discord", "campaign" and
  // "accounts", and "/credits" is not a key in it, so moving this step could
  // not strand a page behind a prerequisite that now comes later. Pinned by a
  // case in onboarding-roadmap-shared.test.ts rather than by this sentence.
  | "credits"
  | "campaign"
  // ⛔ TOMBSTONE — "partner-call" ("Book your partner call") was a step here
  // from 2026-08-08 until 2026-09-01.
  //
  // Owner, 2026-09-01, verbatim: *"dont make this a step for onboarding"*.
  //
  // ⚠️ THE BOOKING SURFACE IS NOT REMOVED, AND NOTHING ABOUT IT CHANGED. This
  // is a CHECKLIST removal only. Every way a creator reaches the call still
  // ships and is still reachable:
  //   · `PartnerCallCard` is mounted unconditionally on /settings
  //     (app/settings/page.tsx) — which IS `PARTNER_CALL_SURFACE_PATH`, and is
  //     still in `CREATOR_UNGATEABLE_PATHS`, so it can never be gated shut;
  //   · the deal-creation wizard's `StepPartnerCall`;
  //   · `BoostCampaignPanel` on the deal page;
  //   · `GET/POST /api/creator/partner-call` and `resolvePartnerCallState`.
  // `PARTNER_CALL_STEP_TITLE` and `PARTNER_CALL_SURFACE_PATH` therefore keep
  // several consumers each and were NOT deleted.
  //
  // ⚠️ THE ACCOUNTS GATE MOVED DOWN A LAYER, IT DID NOT VANISH. `NAV_RULES`
  // can only name a step id, so with the step gone the accounts-surface rule
  // drops to ["discord", "campaign"] and the partner call no longer produces a
  // NAV LOCK. That lock was always a NUDGE — the real refusal is at the connect
  // ACTION and is untouched: `campaign-bind-guard.ts` →
  // `isAdminControlledConnect` still refuses a creator's own OAuth bind on a
  // BOOSTED deal regardless of any nav rule. Losing an advisory padlock while
  // the enforcement stands is exactly the shape of this directive.
  //
  // Removed rather than kept as a permanently-skipped row for the SAME reason
  // "drive" was (see that tombstone below): this checklist renders
  // `steps.filter((s) => !s.skipped)` and drives a percentage, so a
  // visible-but-uncounted row sits forever unticked beside a "100%".
  //
  // `signals.partnerCallRequired` / `partnerCallSatisfied` are KEPT and are now
  // accepted-and-ignored — see their docblocks.
  // ⛔ TOMBSTONE — "drive" was a step here until 2026-08-08.
  //
  // Owner, verbatim: "For the new onboarding flow don't require people to
  // connect their Google Drive. I'm moving away from that onto just using
  // Ripple."
  //
  // MOVING AWAY FROM IS A DIRECTION, NOT A DELETION. Google Drive is still a
  // fully supported posting source and NOTHING about the feature was removed:
  // `components/posts/DriveAutoPostSettings.tsx` still ships (reachable from
  // the Auto Poster's "Your accounts" button → the Google Drive row, which is
  // its one and only entry point), the batch-import routes
  // (`/api/videos/from-drive-batch`, `/from-drive-folder`, `/api/drive/folders`),
  // the `POST /api/campaigns/[id]/drive-watch` cron wiring and the folder
  // picker are all untouched. What changed is that connecting it is no longer
  // a CHECKLIST OBLIGATION.
  //
  // The step's job — "this is how videos get IN" — is now carried by the
  // in-Ripple upload path, which is the DEFAULT surface of the page every
  // creator lands on: /posts/create?tab=new → the composer's "Choose a video
  // file" drop zone → `POST /api/videos/presign`. The "publish" step below
  // points straight at it.
  //
  // It was REMOVED rather than kept as an optional row because this checklist
  // renders `steps.filter((s) => !s.skipped)` and drives a percentage: an
  // always-skipped row is invisible anyway, and a visible-but-uncounted row
  // would sit permanently unticked next to a "100%" — a checklist that looks
  // broken forever. See `requiresDriveForPlan` below, which is KEPT (returning
  // false) so the tier reasoning that used to live here stays readable.
  | "accounts"
  // Owner, 2026-08-27: *"use inspiration library should be a step just
  // checking out the inspriatoin library"*. Sits AFTER `accounts` because
  // NAV_RULES gates /inspiration on that step — a creator cannot open the
  // page, so cannot complete this, until their accounts are connected.
  | "inspiration"
  // Owner, 2026-09-04, verbatim: *"I need to add, chekc out editing page to it
  // for pro and max plan"*. The sibling of "inspiration": a step completed by
  // GOING AND LOOKING, stamped once on the first open of /editing.
  //
  // ⚠️ THE ONE PLAN-KEYED STEP ON THIS CHECKLIST, and it is `skipped`, not
  // `optional`. Editing IS a plan feature — `isLiteEditingLocked` (PRO / MAX /
  // ADMIN) is the SAME predicate the page guard `redirectIfLiteEditingLocked`
  // and the greyed sidebar row already read — so on LITE and FREE the step is
  // not "encouraged but unmet", it does not apply at all. `skipped` is the flag
  // that means that, and it also keeps the percentage honest: a LITE creator's
  // denominator is unchanged and they still reach 100%.
  //
  // ⛳ THIS BREAKS THE "EVERY TIER GETS THE SAME STEP LIST" INVARIANT, WHICH WAS
  // NEVER A RULE — it was the true statement left behind when the tier-keyed
  // "drive" step was deleted on 2026-08-08 (see that tombstone), and two tests
  // pinned it as an invariant. The owner has now asked for a tier-keyed step
  // again, in those words, so those two assertions were changed to say what is
  // now true: the tiers differ by EXACTLY this step and nothing else.
  //
  // ⛔ IT GATES NO ROUTE. `NAV_RULES` is untouched: this is a checklist item,
  // not a lock. /editing already has two server guards of its own.
  | "editing"
  // The same 2026-09-05 message: `finances.mp4`. EVERY plan, no skip — getting
  // paid is not a tier feature, and `/finances` is already in the sidebar for
  // every creator.
  | "finances"
  | "publish";

/**
 * ⬅️ `LITE` ADDED in the V2 catch-up merge. The roadmap is reached with an
 * `effectivePlan(...)` value, and that union gained LITE when the tier shipped
 * (lib/plan-tiers.ts) — leaving it out here made every caller a type error.
 */
export type CreatorPlan = "FREE" | "LITE" | "PRO" | "MAX" | "ADMIN";

export interface CreatorOnboardingStep {
  id: CreatorOnboardingStepId;
  title: string;
  description: string;
  href: string;
  completed: boolean;
  skipped: boolean;
  /**
   * SHOWN, BUT NOT ENFORCED — because we could not get a definitive answer
   * about it, not because the product decided it does not matter.
   *
   * An optional step renders in the checklist, is labelled as not required
   * right now, and is excluded from `done`/`total`/`pct`/`trail`, can never be
   * `nextStep`, and counts as satisfied for `NAV_RULES`.
   *
   * ═══ IT HAS EXACTLY ONE PRODUCER, AND ONE MEANING ══════════════════════════
   * The "discord" step sets it when the membership check came back
   * INDETERMINATE: our bot is misconfigured, Discord rate-limited us, or
   * Discord was unreachable. Joining is MANDATORY (owner, 2026-08-14:
   * *"joining discord should just be mandatory across all creators"*) — this
   * flag is not a softer product decision, it is the admission that we cannot
   * currently prove anything, and that walling a creator on our own outage is
   * not a thing we are willing to do.
   *
   * ═══ WHY NOT `skipped`, WHICH IS ALSO NON-BLOCKING ═════════════════════════
   * `skipped` HIDES the row (`steps.filter((s) => !s.skipped)`). An outage must
   * be SURFACED, not silently passed: a creator who is about to be required to
   * join needs to see that we tried and could not check, and needs the "try
   * again" affordance the join panel renders beneath it. `skipped` stays
   * reserved for its existing meaning — this deployment has no Discord at all,
   * so there is genuinely nothing to join and nothing to say.
   *
   * ═══ WHY IT IS EXCLUDED FROM THE PERCENTAGE ════════════════════════════════
   * The card's only exit condition is `done >= total`. Counting a step nobody
   * can currently complete would strand every creator below 100% for the
   * duration of a Discord outage, on a checklist that visibly cannot finish.
   *
   * Absent ⇒ required, so every other step is unchanged.
   */
  optional?: boolean;
  /**
   * WHERE THIS STEP SITS IN THE SEQUENCE (2026-09-04). Owner, verbatim:
   * *"You can't move on to the next step until you've completed the steps in
   * order."* and *"The video should be gated sequentially to make sure that
   * they can't watch ahead."*
   *
   * · `done`    — finished (see the sequence walk in the builder).
   * · `current` — the row the creator is on. Its video may be played.
   * · `locked`  — a step above it is not done. NOTHING about it may be opened:
   *               the server does not even sign its video, and the play route
   *               refuses it 403.
   *
   * An OPTIONAL step (today: `publish`, and `discord` during a Discord outage)
   * takes a state like any other but never BLOCKS the steps after it — see the
   * walk. A SKIPPED step is not in the sequence at all and is reported `done`
   * so it can never hold anyone up.
   *
   * ⛔ IT IS NOT A SECOND OPINION ABOUT `completed`. `completed` stays exactly
   * what it was — the live predicate — and `state` is derived from it (plus the
   * video and, in MANUAL mode, the creator's own tick). A surface that wants
   * "is this finished" must read `state === "done"`, because in MANUAL mode
   * `completed` is not the question being asked.
   *
   * ═══ OPTIONAL, LIKE EVERY OTHER FIELD ON THIS INTERFACE THE BUILDER FILLS ══
   * `buildCreatorOnboardingRoadmap` ALWAYS produces `state`, `videos` and
   * `canCheckOff`, so nothing a creator loads is ever missing them. The `?` is
   * for the hundreds of hand-built fixtures, harnesses and tests that construct
   * a step literal — the same reason `optional`, `media`, `discord` and
   * `display` are optional — and it keeps the three parallel lanes building
   * against this type from having to restate a sequence they are not computing.
   *
   * ⚠️ THE FAIL-OPEN READING IS `state ?? "current"`, `videos ?? []`,
   * `canCheckOff ?? false`. Absent must never render a padlock: a lock that
   * flashes because a fixture (or a half-loaded fetch) said nothing is the
   * exact failure `navLockStep` already fails open to avoid.
   */
  state?: CreatorStepState;
  /**
   * THE LESSONS ON THIS STEP, IN THE ORDER THE CREATOR MUST WATCH THEM. Empty
   * when the admin attached none.
   *
   * Owner, 2026-09-05, on the "Set up your UGC deal" row: *"this is boosted vs
   * normal posting video theres another video on how to set up ugc deals thats
   * what I was thinking to have, but you can have both videos here"*. So this
   * is a LIST, and the order is behaviour: the second lesson is `locked` until
   * the first is finished, and the step's video requirement is satisfied only
   * when EVERY required lesson has been reached the end of.
   *
   * `required` is true whenever a lesson is attached, unless the admin listed
   * this step in `optionalVideoSteps`. Owner: *"Make it mandatory for them to
   * watch it. Don't make it so it tracks how much of the video is watched. If
   * it just reaches the end then you can just complete the video."*
   *
   * `watchedAt` is an ISO STRING, not a Date, and deliberately: this object is
   * serialised straight to the client by GET /api/creator/onboarding-roadmap,
   * where a Date is a string anyway. Typing it as a Date would be a lie on
   * every client read — the same reason `display` is flattened to booleans.
   */
  videos?: CreatorStepVideo[];
  /**
   * May THIS creator tick this step off by hand right now? MANUAL mode only,
   * current step only, and only once the video (if required) is finished.
   *
   * ⛔ FALSE FOR EVERY SYSTEM CREATOR, ALWAYS. The complete route re-checks all
   * three conditions server-side; this field is what stops the button being
   * rendered, never what authorises the write.
   */
  canCheckOff?: boolean;
  /**
   * Optional instructional media an admin attached as a raw http(s) URL.
   * Absent on an untouched deployment. Used when no platform-org lesson is set.
   */
  mediaUrl?: string;
  /**
   * OPTIONAL MATERIAL an admin attached to this step — videos, files, links
   * and/or written notes, resolved from platform-org `Lesson` rows.
   *
   * ONE ENTRY PER LESSON, in the same order as `videos`, and matched to it by
   * `lessonId` rather than by index: resolution drops a lesson that is gone or
   * not the platform org's, so the two lists can be different lengths.
   *
   * Resolved SERVER-side only (`resolveCreatorStepMedia`). Absent means no
   * admin attached anything, or resolution failed. Both render the step as it
   * does today.
   *
   * ⚠️ IT IS NOT A COMPLETION SIGNAL. `completed` stays a predicate over live
   * product state; watching the video ticks nothing.
   *
   * ⛔ `videoUrl` IS NULL ON A LOCKED STEP, and that is the "can't watch ahead"
   * rule rather than a resolution failure — see `resolveCreatorStepMedia`.
   */
  media?: CreatorStepMedia[];
}

/**
 * How this creator's roadmap decides a step is done. Mirrors the Prisma enum
 * `RoadmapMode` (`User.roadmapMode`), structurally rather than by import
 * because this module is loaded by client components.
 *
 * · SYSTEM — the live predicate (a deal exists, an account is connected, the
 *   page was opened). Every account created from 2026-09-04 on.
 * · MANUAL — the creator ticks each step themselves. Every account that
 *   already existed when this shipped, set once by the backfill in
 *   `20260904140000_creator_roadmap_mode_and_step_progress`.
 *
 * Owner, 2026-09-04: *"for v2 everyone should get the onboarding roadmap page,
 * people who are already onboarded too, but those people should be able to
 * check things off themselves instead of the system checking for them."*
 */
export type CreatorRoadmapMode = "SYSTEM" | "MANUAL";

/** Where a step sits in the sequence. See `CreatorOnboardingStep.state`. */
export type CreatorStepState = "done" | "current" | "locked";

/**
 * A step BEFORE the sequence has been walked — everything the code literals and
 * the admin's content overrides decide, and nothing the walk decides.
 *
 * It exists so the six step literals in `buildCreatorOnboardingRoadmap` cannot
 * hand-write a `state`. There is exactly one producer of `state`, `videos` and
 * `canCheckOff` (the walk), and this type is what makes that a compile error
 * rather than a convention.
 */
export type CreatorStepDraft = Omit<
  CreatorOnboardingStep,
  "state" | "videos" | "canCheckOff"
>;

/**
 * The step's gating video, as the client sees it.
 *
 * ⛔ NO URL HERE. A play URL is minted per request by
 * `GET /api/creator/onboarding-roadmap/steps/[stepId]/video/play`, which
 * refuses a LOCKED step — that refusal is the "can't watch ahead" rule, and it
 * only works because the roadmap payload never carries a playable link.
 */
export interface CreatorStepVideo {
  readonly lessonId: string;
  /** Must be watched to the end before the step can finish. */
  readonly required: boolean;
  /** ISO timestamp of the finish, or null. See the field's docblock. */
  readonly watchedAt: string | null;
  /**
   * An EARLIER lesson on this same step is unfinished, so this one may not be
   * played yet. Owner: *"the second unlocks when the first is finished"*.
   *
   * The step's own `state` is the OTHER half of the same rule (a locked STEP
   * plays nothing at all); this one orders the lessons inside one open step.
   */
  readonly locked: boolean;
}

/**
 * One creator's stored progress on one step — the two facts no code predicate
 * can answer. Rows are lazy: absent means nothing watched and nothing ticked.
 *
 * Accepts a `Date` (the server loader hands Prisma rows straight through) or an
 * ISO string (a fixture, a harness, a re-hydrated payload).
 */
export interface CreatorStepProgressSignal {
  readonly videoWatchedAt?: Date | string | null;
  readonly manualCompletedAt?: Date | string | null;
  /**
   * WHICH of this step's lessons have been reached the end of.
   *
   * ⚠️ AN EMPTY LIST BESIDE A SET `videoWatchedAt` MEANS "ALL OF THEM", and
   * that one rule is the whole compatibility story for rows written before a
   * step could carry more than one lesson. Without it, every creator who had
   * already finished a step's video would be asked to watch it again the day
   * this shipped.
   */
  readonly watchedLessonIds?: readonly string[];
}

/**
 * A step's attached material, path-free and client-safe.
 *
 * Every URL here is a SHORT-LIVED SIGNED one, minted per request. Nothing in
 * this object is a storage path, and none of it is safe to cache.
 */
export interface CreatorStepMedia {
  /** The source lesson, so a surface can key/dedupe without exposing storage. */
  readonly lessonId: string;
  readonly title: string;
  /**
   * Signed playback URL — the web rendition when the transcode worker has
   * produced one, the original otherwise. `null` means no video OR a signing
   * failure; both render "no video here", never a broken player.
   */
  readonly videoUrl: string | null;
  readonly durationSec: number | null;
  /** Signed download for the lesson's PDF. Null ⇒ none, or signing failed. */
  readonly pdfUrl: string | null;
  /** The written body, when the lesson has one. */
  readonly textContent: string | null;
  /** The lesson's own `resources` JSON — plain outbound links. */
  readonly links: ReadonlyArray<{ readonly label: string; readonly url: string }>;
  /**
   * Org-library attachments (files AND links), already signed. Mirrors
   * `OrgResourceAttachment` so `OrgResourceAttachmentList` can render these.
   */
  readonly resources: ReadonlyArray<{
    readonly id: string;
    readonly kind: "IMAGE" | "PDF" | "VIDEO" | "LINK";
    readonly title: string;
    readonly url: string | null;
    readonly downloadUrl: string | null;
  }>;
}

export interface CreatorOnboardingRoadmap {
  partnerCallBookingUrl?: string | null;
  steps: CreatorOnboardingStep[];
  trail: Array<{ status: "done" | "upcoming"; completed: boolean }>;
  done: number;
  total: number;
  pct: number;
  nextStep: CreatorOnboardingStep | null;
  focusMode: boolean;
  /**
   * ALWAYS `false` since 2026-08-08 — typed as the literal, not `boolean`, so
   * reintroducing a required-Drive path is a COMPILE error rather than a
   * silent product regression.
   *
   * Kept (not deleted) precisely because it is the machine-readable statement
   * of the owner's directive. Deleting the field would delete the very thing a
   * future regression would have to flip.
   */
  requiresDrive: false;
  /**
   * SYSTEM or MANUAL for this creator. See {@link CreatorRoadmapMode}.
   *
   * ⚠️ OPTIONAL FOR FIXTURES ONLY, AND ABSENT MEANS "SYSTEM". Every builder
   * call produces one, so nothing a creator loads is ever missing it; the `?`
   * exists so a hand-built harness roadmap stays valid, exactly as `discord`
   * and `display` are optional for the same reason.
   *
   * ⛳ "SYSTEM" IS THE RIGHT ABSENT-READING BECAUSE IT IS THE STRICTER ONE.
   * Every check in the tree is `mode === "MANUAL"`, so a missing value falls
   * through to today's behaviour — a fixture cannot accidentally hand a creator
   * an unlocked product. The loader is what makes it true for real creators; it
   * reads the column rather than guessing.
   */
  mode?: CreatorRoadmapMode;
  /**
   * Still a REAL fact, still queried, still worth surfacing: this creator has
   * at least one Google Drive watch folder with live tokens. It is what
   * distinguishes the existing-Drive cohort (whose integration keeps working
   * untouched) from everyone else — it just no longer gates anything.
   */
  driveLinked: boolean;
  effectivePlan: CreatorPlan;
  /**
   * The Discord join gate, carried through verbatim so a surface can render
   * the honest state (joined / not linked / our bot is down / channels still
   * opening / channels could not be opened) WITHOUT a second fetch. Exactly
   * what the editor roadmap does with its own `discord` field.
   *
   * OPTIONAL: absent means the caller did not resolve it (a fixture, a review
   * harness, a client-side rebuild), and a surface must then render the step
   * as a plain checklist row rather than invent a status. Never render an
   * absent gate as "all good".
   */
  discord?: CreatorDiscordJoinGateView;
  /**
   * DEEP LINK INTO THIS CREATOR'S OWN PRIVATE DISCORD CHANNEL, or null.
   *
   * Owner, 2026-09-05: the joined Discord row offers *"Open your Discord
   * channel"* beside *"Reconnect Discord"*. Built by
   * `discordChannelUrl` (lib/discord/support-link.ts) from the provisioning
   * row, SERVER-side, in `getCreatorOnboardingRoadmap`.
   *
   * ⚠️ NULL IS THE COMMON ANSWER AND IS NOT AN ERROR. The sweep that opens the
   * channels runs on a different service; a creator can be a confirmed member
   * for ten minutes before their room exists, and on a deployment with no
   * staff roles configured it never will. A null renders NO button rather than
   * `discord.com/channels/null/null` — the dead link `resolveSupportDestination`
   * already refuses to build.
   */
  discordChannelUrl?: string | null;
  /**
   * THE EFFECTIVE ROUTE GATING for this creator — the code table with the
   * admin's configuration merged in and validated.
   *
   * It rides on the roadmap rather than being read from module scope because
   * it is now per-deployment CONFIGURATION, and module scope is shared across
   * requests on the server. Every surface that locks a nav item already
   * receives this object (or its `steps`), so passing `roadmap.navRules`
   * alongside is what makes an admin's change apply in the sidebar, the tools
   * hub, the accounts modal and the server-side page guard at the same instant
   * rather than in three of the four.
   */
  navRules: CreatorNavRules;
  /**
   * THE ONBOARDING PAGE'S DISPLAY PREFERENCES — presentation, never progress.
   *
   * ⛔ IT MUST NEVER BE AN INPUT TO ANYTHING ABOVE IT IN THIS INTERFACE.
   * `done`, `total`, `pct`, `trail`, `nextStep`, `focusMode` and `navRules` are
   * computed by `buildCreatorOnboardingRoadmap` from live predicates, and this
   * field is attached by the SERVER LOADER afterwards — the same "material is
   * presentation" placement `media` gets through `attachMediaToRoadmap`. That
   * ordering is the guarantee: the builder never receives it, so a dismissal
   * cannot tick a step, move a percentage, or unlock a gated route. A creator
   * who dismisses the page and then disconnects every account has an unfinished
   * roadmap they are simply not being shown.
   *
   * OPTIONAL for the same reason `discord` is: a fixture or a client-side
   * rebuild did not resolve it, and absent must read as "show the page", never
   * as a guessed dismissal.
   */
  display?: CreatorRoadmapDisplay;
}

/**
 * The two display-only stamps behind {@link CREATOR_ROADMAP_PATH}, flattened
 * to booleans for the client (the columns are `User.roadmapCelebratedAt` and
 * `User.roadmapDismissedAt`; the exact instants are of no interest to any
 * surface, only whether they are set).
 */
export interface CreatorRoadmapDisplay {
  /** Versioned presentation receipt; never used to calculate step completion. */
  readonly rolloutVersion?: string | null;
  readonly rolloutPending?: boolean;
  /** The completion burst has already played once. Do not replay it. */
  readonly celebrated: boolean;
  /** The creator put the page away. REVERSIBLE - see `roadmapDismissedAt`. */
  readonly dismissed: boolean;
}

/**
 * Should the onboarding page and its nav entry be HIDDEN for this creator?
 *
 * The single predicate every surface asks, so hiding the sidebar entry
 * (components/layout/Sidebar.tsx, which already holds this roadmap object) is
 * one call and not a re-derivation. Absent `display` fails OPEN to visible.
 *
 * ⚠️ "Hidden" is the whole meaning. It says nothing about whether onboarding is
 * finished - ask `creatorOnboardingUnfinished` for that, which reads only the
 * live predicates. Do not use this one to gate a route, unlock a feature, or
 * decide a bounce.
 */
export function creatorRoadmapPutAway(
  roadmap: Pick<CreatorOnboardingRoadmap, "display"> | null | undefined,
): boolean {
  return roadmap?.display?.dismissed === true;
}

/**
 * Is the Onboarding NAV ROW hidden for this creator? The stamp AND a finished
 * roadmap, never the stamp alone.
 *
 * ═══ WHY THE SECOND HALF IS NOT OPTIONAL ════════════════════════════════════
 * Owner, 2026-09-06, against a 100% page: *"You should be able to dismiss it.
 * This page should not stay there. Videos will always be in settings."*
 *
 * `creatorOnboardingBounce` sends an UNFINISHED creator to `/roadmap` on every
 * navigation. The stamp is presentation and can outlive completion — dismiss at
 * 100%, then disconnect every account, and `nextStep` is non-null again. Hiding
 * the row on the stamp alone would put that creator on a destination with no
 * entry point in their own nav, which is the 2026-08-31 ping-pong wearing a
 * different hat. Requiring `!creatorOnboardingUnfinished` means the row comes
 * BACK the moment the roadmap re-opens, from live data, with nothing to unset.
 *
 * ⛔ IT IS NOT A ROUTE GUARD, and `app/roadmap/page.tsx` deliberately does not
 * read it. The page itself always renders — that is what makes Settings ->
 * Setup Guide -> "Watch videos" a working door for a creator who put the row
 * away, and what stops a dismissal from ever serving an empty `<main>` again.
 */
export function creatorRoadmapHidden(
  roadmap:
    | (Pick<CreatorOnboardingRoadmap, "display"> &
        Pick<CreatorOnboardingRoadmap, "nextStep">)
    | null
    | undefined,
): boolean {
  if (!roadmap) return false;
  return creatorRoadmapPutAway(roadmap) && !creatorOnboardingUnfinished(roadmap);
}

/**
 * Hang resolved material on a finished roadmap. Pure, and AFTER the build on
 * purpose: done/total/pct/trail/nextStep and the nav-rule cycle check must be
 * computed from steps whose meaning is settled. Material is presentation; it
 * can never move a percentage or unlock a route.
 *
 * `nextStep` is re-pointed at the merged step in the new `steps` array so the
 * checklist row and the "Continue:" CTA share one object.
 */
export function attachMediaToRoadmap(
  roadmap: CreatorOnboardingRoadmap,
  mediaByStep: ReadonlyMap<string, CreatorStepMedia[]>,
): CreatorOnboardingRoadmap {
  if (mediaByStep.size === 0) return roadmap;
  const steps = roadmap.steps.map((step) => {
    const media = mediaByStep.get(step.id);
    return media && media.length > 0 ? { ...step, media } : step;
  });
  return {
    ...roadmap,
    steps,
    nextStep: roadmap.nextStep
      ? (steps.find((s) => s.id === roadmap.nextStep!.id) ?? roadmap.nextStep)
      : roadmap.nextStep,
  };
}

/**
 * The client-safe shape of `lib/discord/creator-join-gate.ts`'s gate.
 *
 * Structurally declared here rather than imported: that module reaches prisma,
 * and this file is imported by client components. Same "one literal, two
 * importers, no drift" reasoning `DISCORD_LINK_START_PATH` already uses — and
 * the server builder assigns the real type into this one, so a drift between
 * the two is a COMPILE error at `lib/creator/onboarding-roadmap.ts`, not a
 * runtime surprise.
 */
export interface CreatorDiscordJoinGateView {
  readonly allowed: boolean;
  readonly reason: string;
  readonly message: string;
  readonly joinUrl: string;
  readonly actionLabel: string;
  readonly userActionable: boolean;
  readonly retryAfterSeconds?: number;
  // Mirrors `CreatorChannelState`. "stalled" was added 2026-08-14 for the
  // split-deployment trap (the app is configured, the Railway worker that runs
  // the sweep is not). The mismatch was caught by tsc at the server builder's
  // assignment, which is exactly the drift detector this duplicated-shape
  // arrangement is for.
  readonly channels:
    | "ready"
    | "pending"
    | "stalled"
    | "failed"
    | "unavailable"
    | "unknown";
  readonly channelMessage: string | null;
}

export interface CreatorOnboardingSignals {
  partnerCallBookingUrl?: string | null;
  /**
   * SYSTEM or MANUAL — `User.roadmapMode`, read by the server loader.
   *
   * ABSENT ⇒ "SYSTEM", and that default is the safe one for a FIXTURE: it
   * keeps every existing caller, harness and test producing exactly the
   * roadmap they produced before. It is NOT the safe default for a real
   * creator, which is why the loader reads the column rather than guessing —
   * a pre-cutover creator wrongly treated as SYSTEM is walled behind steps
   * they finished months ago.
   */
  roadmapMode?: CreatorRoadmapMode;
  /**
   * Stored per-step progress, keyed by step id (`CreatorOnboardingStepProgress`
   * rows). Absent, or a step with no entry, means nothing watched and nothing
   * ticked — the correct starting state for every creator.
   *
   * ⛳ IT ENTERS THROUGH THE SIGNALS, WHICH IS THE WHOLE POINT. `display` is
   * the counter-example directly beside it: presentation is bolted on AFTER
   * the build so it can never move a percentage. This IS progress, so it must
   * go in the front door where `done`, `pct`, `trail` and `nextStep` are
   * derived from it. Bolting it on afterwards is how the sequence and the
   * percentage would come to disagree.
   */
  stepProgress?: Readonly<Record<string, CreatorStepProgressSignal>>;
  campaignCount: number;
  /**
   * Has the creator OPENED the inspiration library at least once?
   *
   * Owner, 2026-08-27: *"use inspiration library should be a step just checking
   * out the inspriatoin library"*. Derived from `User.inspirationVisitedAt`,
   * stamped first-wins on page load — not from saves, searches or ask-queries,
   * which would all be a stricter step than the one asked for.
   *
   * OPTIONAL, defaulting false: a hand-built fixture or a degraded settings
   * read must leave the step INCOMPLETE rather than tick something unearned.
   */
  inspirationVisited?: boolean;
  /**
   * Has the creator OPENED the editing page at least once?
   *
   * Owner, 2026-09-04: *"I need to add, chekc out editing page to it for pro and
   * max plan"*. Derived from `User.editingVisitedAt`, stamped first-wins after
   * the page's own access guards pass — not from clips sent or cuts accepted,
   * which would all be a stricter step than the one asked for.
   *
   * OPTIONAL, defaulting false: a hand-built fixture or a degraded read must
   * leave the step INCOMPLETE rather than tick something unearned.
   */
  editingVisited?: boolean;
  /**
   * Has the creator OPENED `/credits` at least once? Derived from
   * `User.creditsVisitedAt`, stamped first-wins by `markCreditsVisited` from
   * the `/credits` server layout. Absent ⇒ not yet, the same fail-open
   * direction as its two siblings: a read error must never tick a step.
   */
  creditsVisited?: boolean;
  /**
   * Has the creator OPENED `/finances` at least once? Derived from
   * `User.financesVisitedAt`, stamped first-wins by `markFinancesVisited`.
   * Absent ⇒ not yet.
   */
  financesVisited?: boolean;
  /**
   * The creator's OWN auto-editing switch (`User.autoEditingEnabled`).
   *
   * ⚠️ IT EXISTS HERE TO STOP A DEAD END, AND FOR NOTHING ELSE. `/editing`
   * redirects anyone with the switch off (app/editing/require-editing-access.ts),
   * so for that creator the "Check out the editing page" step would be a
   * required row whose own CTA bounces them straight back to the roadmap —
   * `creatorOnboardingBounce` would then hold them in onboarding forever. Same
   * "never show a step nobody can complete" rule `discordJoinConfigured`
   * carries, applied to the one arm of the page guard a PRO/MAX plan does not
   * already satisfy (the plan arm is `isPoolEligiblePlan`, true for PRO, MAX and
   * ADMIN — the same tiers this step appears on).
   *
   * ABSENT ⇒ TREATED AS ON, matching the column's `@default(true)` and the
   * guard's own "a missing row is not a switched-off row" reading. A caller that
   * does not pass it gets the step.
   */
  editingAutoEnabled?: boolean;
  /**
   * Has a Google Drive watch folder with live tokens. Passed straight through
   * to `CreatorOnboardingRoadmap.driveLinked`; it no longer completes, skips
   * or blocks anything, because there is no Drive STEP any more.
   *
   * OPTIONAL (2026-08-08) so a caller that does not care about Drive is not
   * forced to invent a value. Absent ⇒ `false`.
   */
  driveLinked?: boolean;
  accountCount: number;
  plannedPostCount: number;
  publishedPostCount: number;
  /**
   * ⚠️ ACCEPTED AND IGNORED since 2026-08-08.
   *
   * The builder no longer reads this. It is still declared (optional) so every
   * existing caller, fixture and harness keeps compiling, and so that a reader
   * who goes looking for "where did requiresDrive go" lands on this note
   * instead of on a type error. See the `"drive"` tombstone above.
   */
  requiresDrive?: boolean;

  // ── The two 2026-08-08 gates ───────────────────────────────────────────────
  //
  // Both are OPTIONAL, and both default to the SKIPPING value. That is a
  // safety property, not laziness: every one of these signals answers "is this
  // gate even configured on this deployment?", and an ABSENT answer must mean
  // "no gate", never "blocked". A caller that forgets to pass them (an older
  // fixture, a harness, a partial mock) gets today's five-step roadmap
  // unchanged rather than a creator wedged behind a step the caller never
  // knew existed.

  /**
   * ⚠️ ACCEPTED AND IGNORED since 2026-08-14. See `discordJoinConfigured`.
   *
   * It meant `isDiscordLinkConfigured()` (DISCORD_CLIENT_ID + NEXTAUTH_SECRET)
   * — "can a creator START the OAuth link?" — which is the WRONG question for
   * a step that promises a private channel in a guild. Still declared (and
   * still optional) so every existing caller, fixture and harness compiles.
   */
  discordLinkConfigured?: boolean;
  /**
   * ⚠️ ACCEPTED AND IGNORED since 2026-08-14. See `discordJoined`.
   *
   * It meant `User.discordUserId != null` — the creator finished the OAuth
   * identify handshake. That is NOT joining: a creator could link and never
   * enter the server, tick this step, and get no channel. The step's own copy
   * promised the channel, so this signal made the checklist lie.
   */
  discordLinked?: boolean;

  /**
   * The creator is CONFIRMED present in the Ripple guild
   * (`assertCreatorDiscordJoin(...).allowed` → the one membership check,
   * `checkDiscordMembershipForUser`). This is the SAME mechanism the editor
   * roadmap's Discord step uses, deliberately rather than a second one.
   *
   * Absent ⇒ not joined, which is the safe direction: an un-ticked optional
   * step nags, it never blocks.
   */
  discordJoined?: boolean;
  /**
   * The MEMBERSHIP check is configured on this deployment
   * (`isDiscordJoinConfigured()` — DISCORD_BOT_TOKEN +
   * DISCORD_COMMUNITY_GUILD_ID). FALSE ⇒ the step is skipped entirely, exactly
   * as the editor roadmap skips on `reason === "not_configured"`.
   *
   * Absent ⇒ skipped. A step nobody can complete must never be shown, and
   * "the caller did not tell us" is not evidence that it can be.
   */
  discordJoinConfigured?: boolean;
  /**
   * Discord answered INDETERMINATELY: our bot is misconfigured, we were rate
   * limited, or Discord was unreachable. TRUE ⇒ the step is shown and honest
   * but NOT enforced (see `CreatorOnboardingStep.optional`).
   *
   * Computed by the server loader as `!gate.allowed && !discordJoinBlocks(gate)`
   * so the roadmap and `boostCampaign` can never disagree about what counts as
   * a real answer. Absent ⇒ false, i.e. treat the answer as definitive, which
   * is safe because a caller that passes no gate also passes
   * `discordJoinConfigured: false` and gets a SKIPPED step.
   */
  discordIndeterminate?: boolean;
  /**
   * The whole gate, carried through to `CreatorOnboardingRoadmap.discord` so
   * the surface can render the honest state without a second fetch. Optional:
   * a caller that only wants the checklist passes the two booleans above.
   */
  discord?: CreatorDiscordJoinGateView;

  /**
   * ⬅️ ACCEPTED AND IGNORED since 2026-09-01. Nothing in this module reads it.
   *
   * Owner, 2026-09-01: *"dont make this a step for onboarding"* — the
   * "partner-call" step it gated is gone (see the tombstone on
   * `CreatorOnboardingStepId`). The field is KEPT rather than deleted for the
   * same reason `requiresDrive` was: callers across the tree still pass it, it
   * is a real fact about the creator, and a stale caller passing `true` must
   * be harmless rather than a type error that pressures someone into
   * resurrecting the step.
   *
   * It still MEANS what it always meant: this creator has a live BOOSTED
   * campaign AND a booking URL is configured (`resolvePartnerCallState()
   * .required`). It simply no longer produces a checklist row.
   */
  partnerCallRequired?: boolean;
  /**
   * ⬅️ ACCEPTED AND IGNORED since 2026-09-01, exactly like the field above.
   *
   * The partner-call gate is satisfied — by the SELF-ATTESTED marker, or
   * because live connected accounts already exist. Computed by
   * `resolvePartnerCallState` so the "already set up" escape hatch lives in
   * one place; see that function for why it must exist. Still consumed by the
   * booking surfaces (`PartnerCallCard`, `BoostCampaignPanel`) — just not by
   * the roadmap.
   */
  partnerCallSatisfied?: boolean;
}

/**
 * ⬅️ ALWAYS FALSE, AND KEPT ON PURPOSE. The "drive" step was REMOVED from
 * `CreatorOnboardingStepId` (see the tombstone on that union): linking Google
 * Drive is a POWER-USER shortcut, not a checklist obligation, and the step's
 * job is carried by the in-app upload path every creator already lands on.
 *
 * The merge restored production's tier-branching body under V2's tombstone
 * comment, which re-armed a requirement for a step that no longer exists —
 * `lib/creator/__tests__/no-drive-onboarding.test.ts` is what caught it. The
 * signature stays so the call site and the tier reasoning above stay readable.
 */
export function requiresDriveForPlan(
  _plan: CreatorPlan,
  _isTrialing: boolean,
): false {
  return false;
}

export function buildCreatorOnboardingRoadmap(
  signals: CreatorOnboardingSignals,
  effectivePlan: CreatorPlan = "FREE",
  /**
   * ADMIN CONTENT OVERRIDES, and they are OPTIONAL on purpose.
   *
   * Absent — which is what every caller passed before 2026-08-15, what every
   * test and fixture still passes, and what an unseeded/unedited deployment
   * resolves to — produces byte-identically the roadmap this function has
   * always produced. There is no seeded copy anywhere: the defaults ARE the
   * literals below. See lib/creator/onboarding-roadmap-overrides.ts for what an
   * override may and may not touch, and why.
   */
  overrides?: CreatorRoadmapOverrides,
): CreatorOnboardingRoadmap {
  const baseSteps: CreatorStepDraft[] = [
    {
      id: "discord",
      title: "Join the Ripple Discord",
      description:
        "Join and we open two private channels just for you: one for support, one for editing. Nobody else in the server can see them.",
      // The Discord card lives at the top of /settings — see
      // components/settings/DiscordConnectionCard.tsx, which explains why the
      // OAuth callback made that the only sane home. Deliberately NOT
      // DISCORD_LINK_START_PATH: that is an API route that 302s to
      // discord.com, so a creator who arrived by mistake would be thrown at a
      // consent screen with no context and no way back.
      href: DISCORD_SETTINGS_PATH,
      // ⚠️ MEMBERSHIP, NOT THE OAUTH LINK (2026-08-14). Was
      // `signals.discordLinked` (= `User.discordUserId != null`), which ticked
      // the moment a creator finished Discord's consent screen — while they
      // were still not in the server and no channel existed. The step's copy
      // promises the channels, so the completion signal has to be the fact the
      // channels depend on. Same mechanism the editor step uses.
      completed: signals.discordJoined === true,
      // Not configured ⇒ not a step. See the signal's docblock.
      skipped: signals.discordJoinConfigured !== true,
      // ── MANDATORY FOR EVERY CREATOR, WITH ONE ESCAPE VALVE. ──────────────
      //
      // Owner, 2026-08-14: *"joining discord should just be mandatory across
      // all creators"*. So this is a REQUIRED step like any other: it counts
      // toward done/total/pct, it can be `nextStep`, and it gates a route
      // through `NAV_RULES`. Not keyed to plan, not keyed to boosted
      // campaigns, not conditional on anything about the creator.
      //
      // ⚠️ THE ESCAPE VALVE IS THE ENTIRE SAFETY ARGUMENT FOR SHIPPING IT.
      // The membership check refuses for SEVEN reasons and only TWO of them
      // are statements about the creator (`not_linked`, `not_in_guild`). The
      // rest are statements about US or about Discord's uptime. Enforcing a
      // mandatory step on those would mean:
      //   · Discord rate-limits us or has an outage ⇒ EVERY new creator is
      //     stuck in onboarding, including ones who just paid us;
      //   · a stale bot token or an unset guild id ⇒ the same, permanently,
      //     and that is the state of several environments RIGHT NOW.
      // So an INDETERMINATE answer sets `optional`, which shows the step and
      // says honestly what happened while enforcing nothing. See
      // `discordJoinBlocks` for the definitive/indeterminate split, and
      // `CreatorOnboardingStep.optional` for what the flag does.
      //
      // Fail OPEN on infrastructure, CLOSED only on a real answer. The cost of
      // failing open is a creator who is briefly not in the Discord, which the
      // sweep reconciles the moment the outage ends. The cost of failing
      // closed is an unrecoverable dead end on a product they have paid for.
      optional: signals.discordIndeterminate === true,
    },
    {
      id: "credits",
      // ⛳ RENAMED AND MOVED 2026-09-05, BOTH IN ONE OWNER MESSAGE. Verbatim,
      // pointing at the row that then read "See how credits work": *"For this
      // step rename it to How boosted versus normal UGC deals and credits
      // work: have both the credits video and the boosted video under that.
      // Move this step above the campaign creation thing."*
      //
      // ⚠️ THE LESSON ORDER FOLLOWS THE TITLE, NOT THE SENTENCE. The owner
      // listed them as "the credits video and the boosted video" but titled the
      // step boosted-first, and the title is what a creator reads before they
      // press play. So `campaign-boosted-vs-normal` plays first and `credits`
      // second (scripts/attach-onboarding-videos.mts). Flipping it is one line
      // in that mapping if the owner wants the other order.
      title: "How boosted versus normal UGC deals and credits work",
      description:
        "How a boosted deal differs from a normal one, and what your credits pay for.",
      href: "/credits",
      // ⛳ PLAN-KEYED COMPLETION, NOT PLAN-KEYED PRESENCE (2026-09-05). This
      // step used to be `skipped: !isCreditMeteredPlan(effectivePlan)` — owner
      // spec Q8, *"LITE isn't credit-metered at all"* — which was right while
      // the step was only about credits: pointing a required row at a page
      // whose nav link a creator cannot see is a dead end.
      //
      // ⛔ SKIPPING IT NOW WOULD HIDE THE BOOSTED VIDEO FROM EVERY LITE
      // CREATOR, and that video is the second thing anyone meets. Half the
      // step is plan-neutral, so the step applies to every plan and the
      // credit-metered half moved into the PREDICATE instead:
      //   · metered (PRO, MAX, and a TRIAL, which resolves to MAX here) — the
      //     creator must open /credits, exactly as before;
      //   · not metered (LITE, FREE, ADMIN, ULTRA) — there is nothing on
      //     /credits for them to see, so the lessons alone finish the step.
      //     `videoSatisfied` in the walk below still holds it until both are
      //     watched, so it is not a free tick; and with no lessons attached at
      //     all it completes immediately, which is the honest answer for a step
      //     that has nothing left to ask of them.
      //
      // Either way it is "just going and looking", never a balance and never a
      // purchase: a step that waited on money changing hands would be a
      // checklist item a creator cannot finish without paying.
      completed: !isCreditMeteredPlan(effectivePlan) || signals.creditsVisited === true,
      skipped: false,
    },
    {
      id: "campaign",
      title: "Set up your UGC deal",
      description: "Create a UGC deal or join your brand's program.",
      // ⛳ THE AUTO POSTER'S DEALS TAB, NOT `/campaigns`. See
      // `DEALS_SURFACE_PATH` — pointing this step at the Auto Poster is what
      // stops the bounce sending a creator back to the roadmap the moment they
      // click Auto Poster, which was the owner's 2026-08-27 report.
      href: DEALS_SURFACE_PATH,
      completed: signals.campaignCount > 0,
      skipped: false,
    },
    // ⛔ The "partner-call" step ("Book your partner call") stood HERE until
    // 2026-09-01 (owner: *"dont make this a step for onboarding"*). See the
    // tombstone on `CreatorOnboardingStepId` for the full reasoning, what was
    // deliberately NOT removed (the booking surface, both constants, the
    // connect-action refusal), and what the checklist copy used to say.
    // ⛔ The "drive" step ("Connect posting source") stood HERE until
    // 2026-08-08. See the tombstone on `CreatorOnboardingStepId`. Its copy
    // ("Ripple watches a folder and fills your planner automatically") and its
    // 2026-07-22 rename from "Connect Google Drive" are preserved there. Drive
    // itself still works and is still reachable — it is just not homework.
    {
      id: "accounts",
      title: "Connect your accounts",
      description: "Link Instagram or TikTok so posts can go live.",
      // The standalone /accounts route is gone (Auto Poster redesign, D5) —
      // this step now deep-links to the Auto Poster with the accounts modal
      // open. The href is ALSO the NAV_RULES key below, so the two must stay
      // the same string.
      href: ACCOUNTS_SURFACE_PATH,
      completed: signals.accountCount > 0,
      skipped: false,
    },
    {
      id: "inspiration",
      title: "Use the inspiration library",
      description: "Have a look around. See what is working for other creators.",
      // ⛳ THE HREF IS A GATED ROUTE, AND THAT IS FINE. NAV_RULES gates
      // "/inspiration" on `accounts`, NOT on this step, so there is no
      // self-gate for `resolveCreatorNavRules` to refuse. It does mean the
      // step is unreachable until accounts are connected, which is why it is
      // ordered after that one rather than before it.
      href: "/inspiration",
      // "Just checking out" is the whole predicate — opening the page ticks it.
      completed: signals.inspirationVisited === true,
      // ⚠️ STILL `false` ON EVERY TIER, INCLUDING LITE, AND THAT IS A DECISION
      // (2026-09-03). The owner moved the library to PRO — *"limit the
      // inspiration page to pro and max plan no lite"* — so a LITE creator's
      // checklist now points at a page that renders `ProUpgradeGate` instead of
      // the workspace.
      //
      // `skipped: !isInspirationPlan(effectivePlan)` was written and REVERTED
      // here, for two reasons:
      //   1. THE STEP IS STILL COMPLETABLE ON LITE. The predicate is
      //      `inspirationVisitedAt`, and `markInspirationVisited`
      //      (app/inspiration/page.tsx) stamps it for ANY session before the
      //      gate renders. So this is not the "a step nobody can complete"
      //      case that `discordJoinConfigured` is skipped for — LITE reaches
      //      100% exactly as before.
      //   2. IT WOULD INVERT A DELIBERATE INVARIANT. Two tests assert the step
      //      list is IDENTICAL across every tier (`no-drive-onboarding.test.ts`,
      //      `onboarding-roadmap-server.test.ts`: "a PRO roadmap and a FREE
      //      roadmap now have the SAME step list"). Making the roadmap
      //      tier-dependent again is a product call about what LITE's
      //      onboarding should say, not a gating fix, and nobody asked for it.
      //
      // ⛳ SO WHAT A LITE CREATOR MEETS HERE IS AN UPSELL PLACED IN THE
      // CHECKLIST. That may well be wanted. If it is not, this line is the
      // one-line change, and the two tests above are what must move with it.
      skipped: false,
    },
    {
      id: "editing",
      title: "Check out the editing page",
      description: "Send a video over and an editor sends the cut back to you.",
      // ⛳ THE SIDEBAR ROW'S OWN HREF, imported rather than typed out — one
      // literal, two consumers. `/auto-edit` was this path until 2026-08-27 and
      // is now a redirect; a second copy of the string here is how a rename
      // silently points the checklist at the old one.
      href: LITE_EDITING_NAV_HREF,
      // "Just checking out" is the whole predicate — opening the page ticks it.
      completed: signals.editingVisited === true,
      // ⛳ PLAN-KEYED PRESENCE. `isLiteEditingLocked` is PRO / MAX / ADMIN; on
      // LITE and FREE the step is absent, not merely unticked. See the step id's
      // own comment for why `skipped` and not `optional`.
      //
      // The second arm is the dead-end guard, NOT a second opinion about the
      // plan: a creator who switched auto-editing off is redirected off
      // /editing, so the step must not be a required row pointing at a page
      // that bounces them. See `editingAutoEnabled`.
      skipped: isLiteEditingLocked(effectivePlan) || signals.editingAutoEnabled === false,
    },
    {
      id: "finances",
      title: "Check your finances",
      description: "Every payment you have earned, per deal and per video.",
      href: "/finances",
      completed: signals.financesVisited === true,
      // EVERY PLAN. Getting paid is not a tier feature.
      skipped: false,
    },
    {
      id: "publish",
      title: "Publish your first video",
      // THIS STEP INHERITED THE DELETED "drive" STEP'S JOB: it is now the
      // roadmap's answer to "how do my videos get in?". `?tab=new` is the
      // composer, whose first control is a full-width "Choose a video file"
      // drop zone wired to `POST /api/videos/presign` — a signed Supabase
      // upload straight into Ripple, no Google Drive anywhere in the path.
      // (Drive is still available for creators who prefer it: Auto Poster →
      // "Your accounts" → Google Drive.)
      description: "Upload a video right here in Ripple. Your first post goes live.",
      href: POSTING_SURFACE_PATH,  // === the NAV_RULES key; one literal, never two
      completed: signals.publishedPostCount > 0,
      skipped: false,
      // Checklist only. Never a nav lock, never nextStep, never a wall.
      optional: true,
    },
  ];

  // Admin CONTENT overrides land HERE — after the code has decided every
  // predicate, before anything is derived from the list. That ordering is the
  // whole safety story: `completed` is already computed from live state and is
  // not in the override's reach, while `done`/`total`/`pct`/`trail`/`nextStep`
  // below are computed from the FINAL list, so a hidden or reordered step can
  // never leave the percentage disagreeing with what the creator sees.
  const drafts = applyCreatorRoadmapOverrides(baseSteps, overrides);

  // Route gating resolves AFTER the step overrides, because the cycle check
  // reads each step's EFFECTIVE href — an admin who repoints a step's link has
  // moved the very edge that decides whether the gating is a trap. Anything
  // unsafe is dropped here and the code table stands in, so a bad stored
  // configuration degrades to today's rules instead of walling creators out.
  const { rules: resolvedNavRules } = resolveCreatorNavRules(overrides?.navRules, drafts);

  const mode: CreatorRoadmapMode = signals.roadmapMode === "MANUAL" ? "MANUAL" : "SYSTEM";

  // September 7: every creator can self-complete any applicable step.
  // The sequence remains a suggested order; stored checkoffs bypass task and video gates.
  // ═══ THE SEQUENCE WALK (owner, 2026-09-04) ════════════════════════════════
  //
  // *"Check if the steps are sequential ... Honestly I probably want it
  // sequential. Just do that: make it so it's sequential. You can't move on to
  // the next step until you've completed the steps in order. Which also means
  // watching the videos."*
  //
  // Walked in DISPLAY order — the list the admin's `order` override produced —
  // because the order a creator reads is the order they must work in. Deriving
  // it from the code order instead would let a reorder show step 3 at the top
  // while step 1 silently held the lock.
  //
  // ── What "done" means, and why it is TWO different questions ─────────────
  // SYSTEM: the live predicate (`completed`), exactly as before.
  // MANUAL: the creator's own tick (`manualCompletedAt`), because the owner
  //   asked for precisely that — *"those people should be able to check things
  //   off themselves instead of the system checking for them"*. A MANUAL
  //   creator who already has five deals still ticks the deal step; that is the
  //   ruling, not an oversight, and it costs them one click on a page that is
  //   now a video course rather than a wall (they are never nav-locked).
  // BOTH: the attached video, if there is one and it is required, must have
  //   been watched to the end. *"Make it mandatory for them to watch it."*
  //
  // ⛔ THERE IS NO "THE SYSTEM CAN SEE IT" EXCEPTION, AND THE ONE THAT EXISTED
  // FOR FOUR HOURS ON 2026-09-05 IS REVERTED. It said a MANUAL step with no
  // video whose live predicate was true counted as done. Owner, same day, on
  // the Max account: *"dont mark it as done on the max account I need to
  // reconnect to the discord."* A step the system reads as finished is exactly
  // the step a creator may still have work to do on — reconnecting a Discord
  // link that is technically live is the case that proved it — so in MANUAL
  // mode EVERY step waits for the creator's own check-off, with no exceptions.
  const progressOf = (id: string): CreatorStepProgressSignal =>
    signals.stepProgress?.[id] ?? {};
  const stamp = (v: Date | string | null | undefined): string | null =>
    v == null ? null : typeof v === "string" ? v : v.toISOString();

  /**
   * THE STEP'S LESSONS, IN ORDER, WITH THE ONE THAT MAY BE PLAYED NEXT OPEN.
   *
   * Owner, 2026-09-05: *"you can have both videos here"*, and the second only
   * *"unlocks when the first is finished"*. So this walks the list the same way
   * the outer walk walks the steps: one unfinished lesson is open, everything
   * after it is `locked`.
   *
   * ⛳ THE COMPATIBILITY RULE LIVES HERE, IN ONE PLACE. A progress row written
   * before a step could carry more than one lesson has `videoWatchedAt` set and
   * `watchedLessonIds` EMPTY. Read literally that is "nothing watched", which
   * would ask every creator who had already finished a step's video to watch it
   * again. So an empty list beside a set stamp reads as "all of them".
   */
  const stepVideos = (id: string): CreatorStepVideo[] => {
    const lessonIds = stepLessonIds(overrides?.steps?.[id]);
    if (lessonIds.length === 0) return [];
    // Attached ⇒ required, unless the admin listed this step in
    // `optionalVideoSteps`. The default is the strict one because the owner's
    // sentence was unconditional; the list is the escape hatch for material
    // that is genuinely a reference rather than a lesson.
    const required = !(overrides?.optionalVideoSteps ?? []).includes(id);
    const progress = progressOf(id);
    const legacyAllWatched =
      progress.videoWatchedAt != null && (progress.watchedLessonIds?.length ?? 0) === 0;
    const watchedIds = new Set(progress.watchedLessonIds ?? []);
    const at = stamp(progress.videoWatchedAt);
    let locked = false;
    return lessonIds.map((lessonId) => {
      const watched = legacyAllWatched || watchedIds.has(lessonId);
      const entry: CreatorStepVideo = {
        lessonId,
        required,
        // ONE stamp for the whole step, so a legacy row still reads as watched.
        // The instant is not rendered anywhere; `!== null` is the whole signal.
        watchedAt: watched ? (at ?? WATCHED_WITHOUT_STAMP) : null,
        locked,
      };
      if (!watched) locked = true;
      return entry;
    });
  };

  let blocked = false;
  const steps: CreatorOnboardingStep[] = drafts.map((draft) => {
    const videos = stepVideos(draft.id);
    // EVERY required lesson, not the first one: *"you can have both videos
    // here"* means the step waits for both.
    const videoSatisfied = videos.every((v) => !v.required || v.watchedAt !== null);
    const progress = progressOf(draft.id);
    // Owner: every creator may check off any step without doing the task or
    // watching its lesson. Keep existing automatic achievements; a saved tick
    // independently satisfies the roadmap and never writes product state.
    const manuallyCompleted = progress.manualCompletedAt != null;
    const finished = manuallyCompleted || (videoSatisfied && mode !== "MANUAL" && draft.completed);

    // A SKIPPED step does not apply to this creator at all (no Discord on this
    // deployment, editing on LITE). It is not rendered, so it must not be able
    // to hold up the steps after it — reported `done`, never blocking.
    if (draft.skipped) {
      return { ...draft, state: "done" as const, videos, canCheckOff: false };
    }

    // ═══ `finished` OUTRANKS `blocked`: A STEP STAYS DONE ONCE DONE ══════════
    //
    // ⛳ OWNER RULING, 2026-09-06. Verbatim, choosing between this and keeping
    // the out-of-order rule, with the cost shown to them: *"A step stays done
    // once done. Cost: retires 'out-of-order progress does NOT unlock' —
    // someone who connects an account before joining Discord would see it as
    // done rather than padlocked."* They took it. That is what this ordering
    // is, and reversing it back is a product change, not a cleanup.
    //
    // ⚠️ IT USED TO BE THE OTHER WAY ROUND, AND THE REASON IT CHANGED MATTERS.
    // `blocked ? "locked" : finished ? "done" : "current"` re-locked work a
    // creator had genuinely completed whenever a step ABOVE them re-opened. The
    // case that forced the decision is a LITE creator who finished everything
    // and then PAID to upgrade to PRO: `credits` is plan-keyed in its PREDICATE
    // (`completed: !isCreditMeteredPlan(plan) || creditsVisited`), so it sits at
    // position two on both plans and silently goes back to incomplete on the
    // upgrade. Measured on `ef3af9c97`, same signals, only the plan changed:
    //     LITE  pct=100  done=6/6  next=null     finances=done
    //     PRO   pct=14   done=1/7  next=credits  finances=LOCKED
    // Four genuinely-finished steps padlocked with "Finish the steps above
    // first", the percentage running backwards, and `creatorOnboardingBounce`
    // throwing the creator back to /roadmap — immediately after they paid.
    // Pinned by `__tests__/qa/onboarding/onb-03-upgrade-retracts-finished-steps.test.ts`.
    //
    // ⛔ WHAT WAS TRADED, WRITTEN DOWN SO NOBODY "RESTORES" IT BY ACCIDENT. A
    // pure function cannot tell "finished before the plan changed" from
    // "finished out of order" — both are a `completed` step below an unfinished
    // one, and the builder has no history. So retiring the re-lock necessarily
    // retires the out-of-order lock too: a creator who connects an account
    // before joining Discord now reads `accounts: "done"` rather than padlocked.
    // The three cases in `onboarding-roadmap-sequence.test.ts` that pinned the
    // old rule were MOVED to this one, not deleted; they still run, with the
    // opposite expectation and this date on them.
    //
    // Two things this does NOT loosen, both deliberately left alone:
    //   · the LESSON walk inside a step (`stepVideos` above) is untouched, so
    //     lesson two still waits for lesson one;
    //   · `canCheckOff` still requires `videoSatisfied` — the MANUAL check-off
    //     button is a different gate and keeps its own.
    const state: CreatorStepState = finished ? "done" : blocked ? "locked" : "current";
    // ⚠️ AN OPTIONAL STEP NEVER BLOCKS, AND THAT IS THE EXISTING RULE, NOT A NEW
    // ONE. `optional` already meant "shown, encouraged, enforced nowhere" (the
    // Discord outage valve, and `publish`), and `stepSatisfied` has always
    // treated it as satisfied for nav. Letting one block the sequence would wall
    // every creator behind an unpublished first video, or behind a Discord
    // outage — the two dead ends `optional` exists to prevent.
    //
    // It still takes a `locked` state when something ABOVE it is unfinished,
    // which is what keeps `publish`'s video from being watched ahead.
    if (state === "current" && draft.optional !== true) blocked = true;

    return {
      ...draft,
      state,
      videos,
      // MANUAL only, the current step only, and only once the video is done.
      // Re-checked server-side by POST .../steps/[stepId]/complete — this field
      // renders a button, it does not authorise a write.
      completed: draft.completed || manuallyCompleted,
      canCheckOff: state !== "done",
    };
  });

  // COUNTABLE = neither skipped (does not apply) nor optional (applies, but is
  // encouraged rather than required). See `CreatorOnboardingStep.optional`.
  const countable = steps.filter((s) => !s.skipped && s.optional !== true);
  // ⚠️ `state === "done"`, NOT `completed`. In MANUAL mode `completed` is the
  // live predicate the owner asked us to STOP consulting, and in either mode a
  // step with an unwatched required video is not finished. Counting `completed`
  // here is how the percentage would come to disagree with the padlocks the
  // creator can see.
  const done = countable.filter((s) => s.state === "done").length;
  const total = countable.length;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const trail = countable.map((s) => ({
    status: s.state === "done" ? ("done" as const) : ("upcoming" as const),
    completed: s.state === "done",
  }));
  // THE CURRENT STEP. Identical in meaning to the old "first non-skipped,
  // non-optional, incomplete step" — the walk sets `current` on exactly that
  // one — so `creatorOnboardingUnfinished` and `creatorOnboardingBounce` keep
  // behaving as they did for a SYSTEM creator with no videos attached.
  const nextStep =
    steps.find((s) => !s.skipped && s.optional !== true && s.state === "current") ?? null;
  // Owner directive 2026-07-17: focus mode clears at the same point the nav
  // tabs it hides unlock. That WAS the "plan" step; that step was removed on
  // 2026-08-27 (owner: *"open planner shouldnt even be a step"*), and the rules
  // it carried moved to "accounts" — so focus mode follows them rather than
  // inventing a second predicate. Keying it off a step that no longer exists
  // would have pinned `focusMode` to true forever.
  //
  // ⚠️ `completed`, NOT `state === "done"` — and that is deliberate, not a
  // line the sequence forgot to update. Focus mode's whole contract is that it
  // clears at the same point the nav tabs it hides unlock, and those tabs
  // unlock on `stepSatisfied`, which reads `completed`. Keying it to the
  // sequence instead would re-hide the dashboard header from a creator whose
  // accounts are connected and whose tabs are already open, because a step
  // ABOVE `accounts` is still outstanding. Pinned by
  // `onboarding-gates-fail-safe.test.ts`.
  const planDone = steps.find((s) => s.id === "accounts")?.completed ?? false;

  return {
    steps,
    trail,
    done,
    total,
    pct,
    nextStep,
    focusMode: !planDone,
    partnerCallBookingUrl: signals.partnerCallBookingUrl ?? null,
    // Hardcoded, and deliberately NOT `signals.requiresDrive`: the signal is
    // accepted-and-ignored (see its docblock) so a stale caller still passing
    // `requiresDrive: true` cannot resurrect the requirement through the back
    // door. The literal `false` type on CreatorOnboardingRoadmap makes any
    // attempt to widen this a compile error.
    requiresDrive: false,
    mode,
    driveLinked: signals.driveLinked === true,
    // ═══ MANUAL CREATORS ARE NEVER NAV-LOCKED, AND THIS ONE LINE IS HOW ══════
    //
    // Owner, 2026-09-04: a creator who was already onboarded gets the roadmap
    // as a video course, not as a wall. They tick their own steps, so a lock
    // keyed to those ticks would padlock a paying creator out of the product
    // they have been using for months — on the strength of a checkbox they have
    // not clicked yet.
    //
    // ⛳ IT IS DONE BY EMPTYING THE EFFECTIVE TABLE RATHER THAN BY TEACHING
    // EVERY READER ABOUT THE MODE, AND THAT IS THE WHOLE ARGUMENT. There are
    // FIVE production surfaces that lock a route — the sidebar, the accounts
    // modal, the tools hub, the Auto Poster's two tabs, and the server guard
    // `redirectIfCreatorNavLocked` — and every one of them already receives
    // `roadmap.navRules` (pinned by `nav-rule-consumers.test.ts`). An empty
    // table means `navLockStep` finds no rule and returns null on all five at
    // the same instant. A fourth `mode` argument would have had to be threaded
    // through each of them by hand, and the one that was forgotten would be a
    // creator locked out of exactly one page.
    //
    // ⛔ IT DOES NOT WEAKEN ANY REAL ENFORCEMENT. Nav rules are a NUDGE — the
    // refusals that matter live at the actions (`isAdminControlledConnect` on
    // an OAuth bind, `redirectIfLiteEditingLocked` on /editing, the plan gates
    // in the sidebar, which are applied AFTER the onboarding lock and win).
    // None of them reads this table.
    navRules: mode === "MANUAL" ? {} : resolvedNavRules,
    effectivePlan,
    ...(signals.discord ? { discord: signals.discord } : {}),
  };
}

/**
 * Route → the step(s) that must be complete before it opens.
 *
 * The value became a LIST (2026-08-08) so one route can wait on more than one
 * step. The accounts surface is the case that forced it: it was already gated
 * on "campaign", and the partner call had to gate the SAME surface without
 * replacing that rule. The partner call was removed 2026-09-01 (owner: *"dont
 * make this a step for onboarding"*), but the LIST form is still load-bearing —
 * that surface still waits on both "discord" and "campaign", and collapsing it
 * back to a bare id would quietly DELETE one of them. A bare id is still
 * accepted (and is still what every other route uses) so those rules read
 * exactly as before.
 *
 * ORDER IS MEANINGFUL: `navLockStep` returns the FIRST unmet step, so the
 * creator is told about the earliest thing they can act on rather than the
 * last one in the list.
 *
 * NO RULE HAS EVER NAMED "drive" — checked when the Drive step was removed
 * (2026-08-08). That is the reason removing the step could not strand a route
 * behind a prerequisite that no longer exists (a permanently locked page).
 * `lib/creator/__tests__/no-drive-onboarding.test.ts` pins it by DERIVING the
 * required-step set from this table rather than trusting this sentence.
 */
const NAV_RULES: Record<string, CreatorOnboardingStepId | readonly CreatorOnboardingStepId[]> = {
  "/finances": "accounts",
  // ⛳ WAS "plan". The "Open your planner" STEP was removed 2026-08-27
  // (owner: *"open planner shouldnt even be a step"*), so the surviving
  // prerequisite for these surfaces is a live connected account — which is
  // also what the owner gated the other four surfaces on.
  "/tools": "accounts",
  // ═══ POSTING AND PLANNING, BOTH ON "accounts" (owner, 2026-08-26) ══════════
  // *"maek the analytics page gated until the peron has connected the social
  // media accounts"* … *"same with posting"* … *"and planning"* … *"same for
  // inspiration page"*. Four surfaces, one prerequisite: a live
  // `ConnectedAccount` (`signals.accountCount > 0`).
  //
  // "campaign" is stacked FIRST because it is genuinely earlier — you cannot
  // connect an account without a UGC deal to bind it to (the accounts modal is
  // itself gated on "campaign"), so a creator held here with no deal must be
  // told about the deal, not about the account they cannot yet connect.
  // `navLockStep` returns the FIRST unmet step, which is exactly that.
  //
  // ⚠️ THE DOORWAY IS NOT GATED, AND THAT IS WHAT MAKES THIS SAFE. These are
  // the Auto Poster's two feature TABS; the page hosting them
  // (`ACCOUNTS_SURFACE_PATHNAME`, "/posts/create") is in
  // `CREATOR_UNGATEABLE_PATHS` and stays open, because it is the ONLY place a
  // creator can connect an account ("Your accounts" → the modal) and the third
  // tab (UGC Deals) is ungated. So a locked composer always has a visible,
  // reachable way to unlock itself on the same screen. Gating "/posts/create"
  // instead would padlock the landing page with the remedy behind the padlock.
  //
  // No cycle: "plan"'s href IS the planner key and "publish"'s IS the composer
  // key, so both steps gain edges to "campaign" and "accounts" — whose own
  // destinations (/campaigns, the accounts modal) do not wait on either.
  // `findNavRuleCycle` proves this rather than trusting the sentence.
  [POSTING_SURFACE_PATH]: ["campaign", "accounts"],
  [PLANNING_SURFACE_PATH]: ["campaign", "accounts"],
  // The accounts surface is gated on the "campaign" step exactly as the old
  // /accounts route was. The key is the FULL ACCOUNTS_SURFACE_PATH
  // ("/posts/create?accounts=1"), never the bare pathname: `isNavUnlocked`
  // does an EXACT string lookup, so keying on "/posts/create" would lock the
  // entire Auto Poster — the creator's landing page — behind the campaign
  // step. The rule must apply to the modal and nothing else.
  //
  // ⛳ "partner-call" WAS STACKED HERE from 2026-08-08 until 2026-09-01, when
  // the owner removed the step (*"dont make this a step for onboarding"*). A
  // rule may only name a step id, so the rule went with the step — the campaign
  // and discord prerequisites are UNTOUCHED.
  //
  // ⚠️ THIS DOES NOT OPEN A HOLE, AND HERE IS WHY. That entry was always the
  // NUDGE, never the enforcement, and this file already said so: `NAV_RULES` is
  // keyed by ROUTE, and `ACCOUNTS_SURFACE_PATH` is one modal reachable from
  // anywhere, so `partnerCallRequired` could only ever answer "does this
  // creator have ANY live boosted campaign", never "is THIS ONE boosted". The
  // ACTUAL per-campaign refusal lives at the connect ACTION and is completely
  // untouched by this change: `lib/connected-account/campaign-bind-guard.ts`
  // refuses a specific BOOSTED campaign's OAuth bind via
  // `isAdminControlledConnect` (lib/connected-account/admin-connect-policy.ts)
  // regardless of whether any nav lock ever fires. A creator who reaches the
  // modal still cannot self-connect a boosted campaign's account. So what was
  // lost is an advisory padlock on a modal; what stands is the refusal that
  // actually protects the partner's account attachment.
  //
  // ⛔ DO NOT "RESTORE" THIS BY INVENTING A NEW STEP ID. The owner removed the
  // checklist row, and a gate that re-adds a row to hold this route would put
  // it straight back. If the nudge is ever wanted again, it belongs in the
  // modal's own locked-panel copy, driven by `resolvePartnerCallState`.
  //
  // TWO prerequisites: "discord" (2026-08-14) and "campaign" (original).
  //
  // Owner: *"joining discord should just be mandatory across all creators"*. A
  // mandatory step that gates nothing is a suggestion, so it enters the rule
  // table like any other required step. It is FIRST because that is its order
  // in the checklist and `navLockStep` returns the FIRST unmet prerequisite —
  // the creator is told about the earliest thing they can act on.
  //
  // ⚠️ THIS SURFACE AND NOTHING ELSE, and the restraint is the point. Discord
  // does NOT gate the planner, the composer, publishing, finances, the
  // dashboard or any campaign surface. A creator who has not joined keeps
  // every part of the product they pay for; what they hit is one modal, with
  // one sentence naming exactly what to do. Making it broader would turn a
  // third-party signup into a hostage situation, which is the failure the
  // indeterminate escape valve exists to prevent — do not undo it here by
  // adding "discord" to five more routes.
  //
  // ⚠️ SAFE BY CONSTRUCTION DURING AN OUTAGE. `stepSatisfied` treats both
  // `skipped` and `optional` as satisfied, and an indeterminate membership
  // answer sets `optional`. So a rate limit, an unreachable Discord, a
  // misconfigured bot or an unconfigured deployment can NEVER lock this route.
  // That is why the rule can be added at all.
  [ACCOUNTS_SURFACE_PATH]: ["discord", "campaign"],
  // "accounts" PREPENDED 2026-08-26 (owner: *"same for inspiration page"*). The
  // "plan" rule is UNTOUCHED underneath it — see the /dashboard note below for
  // why both are kept rather than swapped.
  "/inspiration": "accounts",
  // ═══ EDITING, ON "campaign" (owner, 2026-08-26) ═══════════════════════════
  // *"in onboarding editing page should be gated"* … *"it should be gated till
  // someone creates their ugc account"*. A UGC deal IS a campaign here
  // (`Campaign` in Prisma, "UGC Deal" in the UI), so the prerequisite is the
  // "campaign" step and not a new one.
  //
  // ⚠️ ONE ENTRY, NOT TWO, SINCE 2026-08-27. This block used to carry
  // `"/auto-edit": "campaign"` beside it, because V2 shipped a SECOND editing
  // surface and gating only one left the other open — the exact report. Owner
  // then ruled *"the editing page on v2 should be fully replaced by the one on
  // production"*: `/auto-edit` is deleted and now redirects here, so `/editing`
  // is the whole surface and one rule covers it. A rule on the redirect stub
  // would gate nothing (it renders no UI) while looking like it did.
  //
  // No cycle: this route is no step's `href`, so the campaign step stays
  // reachable from a brand-new account.
  "/editing": "campaign",
  // ⛳ "accounts", NOT "campaign" (owner, 2026-08-27: *"portoflio should be
  // gated until connect accounts is done"*). A portfolio is built out of
  // published work, so gating it one step earlier let a creator open an
  // empty shell before anything could possibly be in it. Same step the
  // other creator surfaces wait on.
  "/dashboard/portfolio": "accounts",
  "/referrals": "accounts",
  // AI Video Feedback is fully disabled (UI cleanup batch 2 — see
  // app/video-feedback/page.tsx, which unconditionally redirects to
  // /posts/create before any lock check runs). This entry currently governs
  // nothing live: no guard reads it and no nav item links here. Kept
  // (not deleted) so the plan-gate wiring doesn't need to be reinvented when
  // the feature — and its guard, currently commented out in page.tsx — comes
  // back.
  "/video-feedback": "accounts",
  // Owner directive 2026-07-22: the sidebar's "Analytics" item (href
  // /dashboard) greys out + locks in lockstep with the SAME "plan" step
  // that already gates Referrals — this is also exactly the condition
  // `focusMode`/`gated` uses to show the /dashboard page's own "Complete
  // your roadmap … to unlock your full dashboard" header, so the nav item
  // and the page it points to now unlock at the same moment.
  // ⚠️ "accounts" PREPENDED 2026-08-26, THE "plan" RULE KEPT (owner: *"maek the
  // analytics page gated until the peron has connected the social media
  // accounts"*).
  //
  // NOT A SWAP, and the distinction is worth the two lines. With the planner
  // now gated on "accounts" above, "plan" (a planner row exists) can only ever
  // be true for a creator who already has an account — so `["plan"]` alone
  // would ALREADY deliver what the owner asked for, transitively. Naming
  // "accounts" explicitly does two things that implication does not: the lock
  // copy reads "Connect your accounts to unlock" (the step the owner named)
  // instead of "Open your planner", and the gate survives someone later
  // ungating the planner, which would otherwise silently reopen analytics to an
  // account-less creator. The 2026-07-22 directive that put "plan" here
  // (analytics unlocks in lockstep with the page's own focusMode header) is
  // unchanged.
  "/dashboard": "accounts",
};

/** Route → the ordered step ids that must be satisfied before it opens. */
export type CreatorNavRules = Record<string, CreatorOnboardingStepId[]>;

/** The code table, normalised so every value is an array. */
export function defaultCreatorNavRules(): CreatorNavRules {
  return Object.fromEntries(
    Object.entries(NAV_RULES).map(([route, need]) => [
      route,
      typeof need === "string" ? [need] : [...need],
    ]),
  );
}

/**
 * Routes an admin may NEVER gate, because gating one is unrecoverable without
 * a database edit.
 *
 * Owner 2026-08-15 asked to choose which features are gated. This is the set
 * that choice cannot reach, and every entry is an ESCAPE HATCH — the ways a
 * creator gets help, changes their plan, or reaches the product at all:
 *
 *   · `ACCOUNTS_SURFACE_PATHNAME` ("/posts/create") is the page every creator
 *     lands on after login (`resolveLoginRedirect`). Gating it is a total
 *     lockout in one click. DERIVED from the constant rather than typed out,
 *     and note it is a DIFFERENT key from `ACCOUNTS_SURFACE_PATH`
 *     ("/posts/create?accounts=1") — rule lookup is exact-string, so the
 *     accounts MODAL stays gateable while the page under it cannot be.
 *   · `DISCORD_SETTINGS_PATH` / `PARTNER_CALL_SURFACE_PATH` (both "/settings")
 *     is the account settings page, the destination of the `discord` roadmap
 *     step, AND the home of `PartnerCallCard`. Gating it would make the Discord
 *     step uncompletable. DERIVED from both constants, and BOTH are kept even
 *     though the partner-call STEP was removed 2026-09-01 (owner: *"dont make
 *     this a step for onboarding"*): the booking card is still mounted there
 *     unconditionally, and it is a surface a creator must always be able to
 *     reach. Dropping the second constant would leave the same string covered
 *     by accident rather than on purpose, and would silently uncover the
 *     booking surface if the Discord card ever moved.
 *   · "/pricing" and "/pricing/decide" are how a creator changes or recovers a
 *     plan. A creator locked out of billing cannot buy their way out of the
 *     lock either. Not derivable from anything today, so pinned by a guard
 *     test that both pages still exist on disk.
 *   · `CREATOR_ROADMAP_PATH` ("/roadmap") is the roadmap itself. Gating it
 *     behind a roadmap step tells a creator to finish a checklist they are
 *     not allowed to open.
 *
 *   · "/support" is how a creator asks for help. See the correction below —
 *     this one was missing, and it was the worst of the set.
 *
 * Not listed because they are not routes and so cannot be gated at all: Log
 * Out (`fullLogout`) and Manage Subscription (a POST to the Stripe portal).
 *
 * ⛳ CORRECTION 2026-09-06 — "/support" WAS MISSING, ON A PREMISE THAT IS FALSE.
 * This docblock used to end "...and help/support (a widget mounted on every
 * page, not a destination)". `app/support/page.tsx` is a real route: the
 * sidebar (`components/layout/Sidebar.tsx:1981`), billing
 * (`app/billing/BillingView.tsx:151`), settings
 * (`components/settings/CreatorSettingsSections.tsx:1061`) and — decisively —
 * `components/V2LaunchBanner.tsx:164` all link to it.
 *
 * That last one is why this mattered on launch day. The V2 launch banner's
 * whole call to action is "contact support in your private Discord channel",
 * and /support is the only page that opens that channel. Measured: `goto
 * /support` during onboarding landed on /roadmap, silently — no message, no
 * toast. So the banner announcing the launch pointed every creator who had not
 * yet finished onboarding at a dead end, during exactly the window when a new
 * creator is most likely to need help.
 *
 * Same class as the two corrections below it (the Auto Poster, the `campaign`
 * step): a checklist that tells you to get help and then refuses to open the
 * page that gives it.
 */
export const CREATOR_UNGATEABLE_PATHS: readonly string[] = [
  // The ONLY page that opens a creator's private Discord support channel, and
  // the destination of the V2 launch banner's CTA. See the correction above.
  "/support",
  ACCOUNTS_SURFACE_PATHNAME,
  DISCORD_SETTINGS_PATH,
  PARTNER_CALL_SURFACE_PATH,
  CREATOR_ROADMAP_PATH,
  "/pricing",
  "/pricing/decide",
  // ⛳ THE THREE WAYS TO COMPLETE THE `campaign` STEP (owner, 2026-08-27:
  // *"when I hit join it goes back to onboarding page"*).
  //
  // These are the deal-creation surfaces. Bouncing a creator off them is the
  // same dead end the Auto Poster had: the checklist says "set up your UGC
  // deal" and then refuses to open any page that can create one, so the step is
  // unreachable from its own call to action.
  //
  // `/campaigns/join` is the one the owner hit, arriving from the "Join" button
  // on the deal list. `/campaigns/new` is its twin, and `/campaigns` is the
  // list itself, which redirects into the Auto Poster's deals tab. All three
  // are exact PATHNAMES: the bounce compares `usePathname()`, which carries no
  // query, so `?master=<id>` on a join link does not need listing.
  //
  // Ungateable rather than merely bounce-exempt, and deliberately so: an admin
  // nav rule that gated deal creation on having a deal would trap every new
  // creator, which is exactly what `resolveCreatorNavRules`' cycle check exists
  // to refuse.
  "/campaigns",
  "/campaigns/new",
  "/campaigns/join",
];

/**
 * The features an admin may put behind a step, with the name they are called
 * in the product.
 *
 * This is the CATALOGUE the authoring screen offers, not the enforcement — the
 * enforcement is `resolveCreatorNavRules`, which refuses anything unsafe no
 * matter where it came from. It is a written list because the labels have to
 * match the sidebar wording an admin recognises, and the sidebar is a client
 * component this module must not import. What is NOT written by hand is its
 * correctness: a guard test asserts every `NAV_RULES` key appears here (so a
 * route that is gated today can always be found and ungated) and that nothing
 * here is in `CREATOR_UNGATEABLE_PATHS`.
 */
export const CREATOR_GATEABLE_ROUTES: ReadonlyArray<{ href: string; label: string }> = [
  { href: ACCOUNTS_SURFACE_PATH, label: "Connect accounts panel" },
  { href: POSTING_SURFACE_PATH, label: "Posting (New video)" },
  { href: PLANNING_SURFACE_PATH, label: "Planning (Planner)" },
  { href: "/inspiration", label: "Inspiration" },
  // ONE editing entry since 2026-08-27 (owner: *"the editing page on v2 should
  // be fully replaced by the one on production"*). `/auto-edit` was the other
  // one; it is deleted and redirects here, and the sidebar row that used to
  // read "Editor Queue" is gone with it, so the label is plain "Editing" again.
  { href: "/editing", label: "Editing" },
  { href: "/dashboard", label: "Analytics" },
  { href: "/dashboard/portfolio", label: "Portfolio" },
  { href: "/finances", label: "Finances" },
  { href: "/referrals", label: "Referrals" },
  { href: "/tools", label: "Tools" },
  { href: "/video-feedback", label: "AI video feedback" },
];

export interface CreatorNavRuleViolation {
  route: string;
  reason: "ungateable" | "unknown-step" | "cycle";
  /** One sentence an admin can act on. */
  detail: string;
}

/**
 * Merge the admin's route gating over the code table, DROPPING anything unsafe.
 *
 * Returns the table to actually enforce plus the reasons anything was refused,
 * so the write path can show them and the read path can ignore them. One
 * function for both on purpose: the rules the admin is told are unsafe and the
 * rules the product refuses to apply can then never be two different sets.
 *
 * ═══ THE THREE REFUSALS ═════════════════════════════════════════════════════
 *
 * 1. UNGATEABLE ROUTE — see `CREATOR_UNGATEABLE_PATHS`.
 *
 * 2. UNKNOWN STEP — a route may only wait on a step that exists in this build.
 *    An unknown id can never be satisfied, and `navLockStep` fails OPEN on a
 *    missing step, so storing one would produce a rule that silently does
 *    nothing. Refusing is more honest than a gate that quietly is not one.
 *
 * 3. CYCLE — and this is the one that actually prevents a mass lockout.
 *    Build a graph over steps: an edge S1 → S2 whenever reaching S1's own
 *    destination requires S2 first. A cycle in that graph is a set of steps no
 *    creator can ever start, and therefore a permanent wall for everyone at
 *    once. Acyclicity is exactly the property "from a brand-new account, there
 *    is SOME order in which every step can be completed", which is the
 *    guarantee asked for, and it subsumes the obvious case of a route gated on
 *    the very step whose call to action points at it (a self-loop).
 *
 *    A cycle is a property of the WHOLE table, not of one entry, so it cannot
 *    be untangled by dropping one rule and guessing which. Any cycle discards
 *    EVERY admin entry and falls back to the code table, which is known good.
 *
 * ⚠️ WHAT IS NOT A REFUSAL: gating a route that happens to be a step's
 * destination. That is legitimate and already shipping — the accounts modal is
 * a step href and is gated on three other steps. Only a CYCLE makes it a trap.
 */
export function resolveCreatorNavRules(
  proposed: Record<string, string[]> | undefined,
  // The DRAFT shape: this runs INSIDE the builder, before the sequence walk has
  // produced a `state` for anything. It reads only `id` and `href`, and a full
  // `CreatorOnboardingStep[]` (what the admin panel passes) is assignable.
  steps: readonly CreatorStepDraft[],
): { rules: CreatorNavRules; violations: CreatorNavRuleViolation[] } {
  const rules = defaultCreatorNavRules();
  const violations: CreatorNavRuleViolation[] = [];
  if (!proposed || Object.keys(proposed).length === 0) return { rules, violations };

  const knownIds = new Set<string>(steps.map((s) => s.id));
  const accepted: CreatorNavRules = {};

  for (const [route, ids] of Object.entries(proposed)) {
    if (CREATOR_UNGATEABLE_PATHS.includes(route)) {
      violations.push({
        route,
        reason: "ungateable",
        detail: `${route} must stay reachable, so it cannot be gated. A creator locked out of it has no way back in.`,
      });
      continue;
    }
    const unknown = ids.filter((id) => !knownIds.has(id));
    if (unknown.length > 0) {
      violations.push({
        route,
        reason: "unknown-step",
        detail: `${route} names a step that does not exist: ${unknown.join(", ")}.`,
      });
      continue;
    }
    if (ids.includes("publish")) {
      violations.push({
        route,
        reason: "unknown-step",
        detail: `${route} cannot wait on publishing a first video. That step is a checklist item only.`,
      });
      continue;
    }
    accepted[route] = ids as CreatorOnboardingStepId[];
  }

  for (const [route, ids] of Object.entries(accepted)) rules[route] = ids;

  const cycle = findNavRuleCycle(rules, steps);
  if (cycle !== null) {
    violations.push({
      route: cycle.route,
      reason: "cycle",
      detail: `This would trap every creator: ${cycle.path.join(" needs ")} needs ${cycle.path[0]} again. Nobody could finish any of them.`,
    });
    // Discard the whole admin table — see the docblock.
    return { rules: defaultCreatorNavRules(), violations };
  }

  return { rules, violations };
}

/**
 * The first cycle in "to do step X you must first satisfy step Y", or null.
 *
 * Y comes from the rules on X's OWN destination: if a creator cannot reach the
 * page a step sends them to, they cannot do the step. Steps the code has
 * already SATISFIED for everyone (skipped on this deployment) are not edges —
 * `stepSatisfied` treats them as met, so they gate nothing and cannot be part
 * of a deadlock.
 */
function findNavRuleCycle(
  rules: CreatorNavRules,
  steps: readonly CreatorStepDraft[],
): { route: string; path: string[] } | null {
  // Keyed by plain `string`: the walk visits ids that came out of a stored
  // blob, so it must be able to ask about an id this build does not have.
  const hrefOf = new Map<string, string>(steps.map((s) => [s.id, s.href]));
  const blockers = (id: string): string[] => {
    const href = hrefOf.get(id);
    if (href === undefined) return [];
    return (rules[href] ?? []).filter((needed) => {
      const step = steps.find((s) => s.id === needed);
      // An already-satisfied step is not a prerequisite anyone can be stuck on.
      return step !== undefined && !(step.skipped || step.optional === true);
    });
  };

  const state = new Map<string, "open" | "done">();
  const stack: string[] = [];

  const walk = (id: string): { route: string; path: string[] } | null => {
    if (state.get(id) === "done") return null;
    if (state.get(id) === "open") {
      const from = stack.indexOf(id);
      return { route: hrefOf.get(id) ?? id, path: [...stack.slice(from), id] };
    }
    state.set(id, "open");
    stack.push(id);
    for (const next of blockers(id)) {
      const found = walk(next);
      if (found !== null) return found;
    }
    stack.pop();
    state.set(id, "done");
    return null;
  };

  for (const step of steps) {
    const found = walk(step.id);
    if (found !== null) return found;
  }
  return null;
}

/**
 * A step counts as satisfied when it is done, not applicable, or OPTIONAL.
 *
 * Optional is included so the two facts can never contradict each other: a
 * step the roadmap refuses to make anyone's `nextStep` must not be able to
 * lock a route either. No rule in `NAV_RULES` names an optional step today
 * (`"discord"` has never appeared there), so this changes nothing live — it
 * makes the invariant true by construction instead of by inspection, the same
 * way `no-drive-onboarding.test.ts` pins the Drive removal.
 */
function stepSatisfied(step: CreatorOnboardingStep): boolean {
  return step.completed || step.skipped || step.optional === true;
}

/**
 * Every step id that gates at least one route, DERIVED from `NAV_RULES` rather
 * than hand-listed.
 *
 * This is the set an admin may NOT mark optional or hidden, and the derivation
 * is the point. `stepSatisfied` treats both `skipped` and `optional` as
 * satisfied, so either flag on a gating step silently OPENS its routes — making
 * "campaign" optional from a form would hand the accounts surface to a creator
 * with no UGC deal to bind an account to. Reading the rule table means a route
 * lock added later protects its step automatically, with no second edit and no
 * list to forget.
 *
 * Today: discord, campaign, accounts. Two ids have left this set by having
 * their STEP deleted, and in both cases the set corrected itself with no edit
 * here — which is the whole argument for deriving it: "plan" (2026-08-27,
 * owner: *"open planner shouldnt even be a step"*) and "partner-call"
 * (2026-09-01, owner: *"dont make this a step for onboarding"*).
 * "inspiration" is deliberately NOT in it, because no rule in `NAV_RULES`
 * names it — the step is a nudge to look around, not a prerequisite for
 * anything. "editing" (2026-09-04) is the same: it is a checklist item, not a
 * gate, and NAV_RULES was left alone when it was added. So "publish",
 * "inspiration" and "editing" are the toggleable ones, and that is the honest
 * count, not an oversight.
 */
export const CREATOR_ROADMAP_NAV_GATED_STEP_IDS: ReadonlySet<CreatorOnboardingStepId> = new Set(
  Object.values(NAV_RULES).flatMap((need) => (typeof need === "string" ? [need] : [...need])),
);

/** True when an admin may change this step's required/optional or hidden state. */
export function isCreatorRoadmapStepToggleable(id: CreatorOnboardingStepId): boolean {
  return !CREATOR_ROADMAP_NAV_GATED_STEP_IDS.has(id);
}

/**
 * Apply admin CONTENT overrides to already-built steps.
 *
 * Three deliberate refusals, each of which is a bug someone would otherwise
 * ship from an admin form:
 *
 *   1. `completed` is NEVER touched. It is a predicate over live state; an
 *      admin restating a step's copy must not change whether a creator has
 *      actually connected an account.
 *   2. `optional` / `hidden` are IGNORED for any step in
 *      `CREATOR_ROADMAP_NAV_GATED_STEP_IDS` — see that constant.
 *   3. An override can only ever ADD `optional`/`skipped`, never clear one the
 *      code computed. The override type says `?: true`, so `false` is not even
 *      representable; that is what keeps the Discord step's fail-open valve
 *      (indeterminate membership ⇒ optional) beyond the reach of an admin edit
 *      and of a hand-written database row.
 */
function applyCreatorRoadmapOverrides(
  steps: CreatorStepDraft[],
  overrides: CreatorRoadmapOverrides | undefined,
): CreatorStepDraft[] {
  if (!overrides || (!overrides.steps && !overrides.order)) return steps;

  const byId = overrides.steps ?? {};
  const edited = steps.map((step) => {
    const o = byId[step.id];
    if (!o) return step;
    const toggles = isCreatorRoadmapStepToggleable(step.id)
      ? {
          ...(o.optional ? { optional: true as const } : {}),
          ...(o.hidden ? { skipped: true } : {}),
        }
      : {};
    return {
      ...step,
      ...(o.title ? { title: o.title } : {}),
      ...(o.description ? { description: o.description } : {}),
      ...(o.href ? { href: o.href } : {}),
      ...(o.mediaUrl ? { mediaUrl: o.mediaUrl } : {}),
      ...toggles,
    };
  });

  const order = overrides.order;
  if (!order || order.length === 0) return edited;

  // Unknown ids are dropped and any step the order omits is appended in CODE
  // order. So a stored order that predates a step being added, or that names a
  // step since deleted, degrades to "the new step goes last" rather than
  // vanishing a step the roadmap still depends on.
  const seen = new Set<string>();
  const ordered: CreatorStepDraft[] = [];
  for (const id of order) {
    if (seen.has(id)) continue;
    const step = edited.find((s) => s.id === id);
    if (!step) continue;
    seen.add(id);
    ordered.push(step);
  }
  for (const step of edited) {
    if (!seen.has(step.id)) ordered.push(step);
  }
  return ordered;
}

/**
 * The CODE DEFAULT for every step, with nothing skipped — the authoring
 * surface's baseline, and the value "reset this field" restores.
 *
 * Built by running the real builder with a neutral signal set rather than by
 * keeping a second copy of the copy. That is the entire reason reset can be
 * trusted: there is exactly ONE place the default title/description/href for a
 * step is written (the literals in `buildCreatorOnboardingRoadmap`), so the
 * admin panel cannot drift from what a creator actually sees, and editing the
 * literal is still all it takes to change the product default.
 *
 * `discordJoinConfigured` is forced ON so the Discord step is present to edit.
 * (`partnerCallRequired: true` was passed here for the same reason until
 * 2026-09-01, when the partner-call step was removed — owner: *"dont make this
 * a step for onboarding"*. It is dropped rather than left as a no-op so this
 * baseline keeps stating, honestly, exactly which configuration an admin's
 * editable step list depends on.) `completed` is meaningless here and callers
 * must ignore it — this is a copy baseline, not anybody's roadmap.
 */
export function creatorRoadmapStepDefaults(): CreatorOnboardingStep[] {
  return buildCreatorOnboardingRoadmap({
    campaignCount: 0,
    accountCount: 0,
    plannedPostCount: 0,
    publishedPostCount: 0,
    discordJoinConfigured: true,
  }).steps;
}

/**
 * THE ONE READER OF `NAV_RULES` — the FIRST unmet prerequisite for a route, or
 * null when the route is open.
 *
 * `isNavUnlocked`, `navLockReason` and the accounts modal's locked panel all
 * delegate here, so a route can never be "locked" by one of them and "open" by
 * another, and the copy a creator reads can never name a different step from
 * the one actually blocking them. That mattered the moment a route grew a
 * SECOND prerequisite: the modal used to hardcode "set up a campaign first",
 * which became a lie for anyone held by the partner call instead.
 *
 * FAILS OPEN, exactly as before: no rule, or a required step that is not in
 * `steps` at all (the roadmap has not loaded yet), means unlocked. A lock must
 * never flash on a legitimate user because a fetch was slow.
 */
export function navLockStep(
  href: string,
  steps: CreatorOnboardingStep[],
  /**
   * The EFFECTIVE rule table — `roadmap.navRules`, which is the code table with
   * the admin's route gating merged in and validated.
   *
   * OPTIONAL, and absent means the CODE table. That keeps every fixture,
   * harness and hand-built step array behaving exactly as it did, and it is the
   * safe direction: a caller that forgets gets today's shipping rules, never no
   * rules at all. Production callers must pass it or an admin's change silently
   * fails to apply on that surface — pinned by
   * `lib/creator/__tests__/nav-rule-consumers.test.ts`, which reads the tree.
   */
  rules?: CreatorNavRules,
): CreatorOnboardingStep | null {
  const table = rules ?? NAV_RULES;
  const need = table[href];
  if (!need || (Array.isArray(need) && need.length === 0)) return null;
  const required = typeof need === "string" ? [need] : need;
  for (const id of required) {
    const step = steps.find((s) => s.id === id);
    // Missing step ⇒ fail open for THAT prerequisite, and keep checking the
    // rest: a half-loaded roadmap must not become a lock, but a prerequisite
    // that IS present and unmet must still be honoured.
    if (step && !stepSatisfied(step)) return step;
  }
  return null;
}

export function isNavUnlocked(
  href: string,
  steps: CreatorOnboardingStep[],
  rules?: CreatorNavRules,
): boolean {
  return navLockStep(href, steps, rules) === null;
}

/**
 * Human copy for a locked nav item — the single source of truth for WHY a
 * route is gated, derived from NAV_RULES + the required step's title. Null
 * means the route is unlocked (or ungated / the required step can't be
 * found, mirroring `isNavUnlocked`'s fail-open behavior). Callers should
 * treat a non-null result as "this item is locked" rather than maintaining
 * a parallel locked check — there is exactly one rule table (NAV_RULES) and
 * exactly one place that reads it for both the boolean and the copy.
 */
export function navLockReason(
  href: string,
  steps: CreatorOnboardingStep[],
  rules?: CreatorNavRules,
): string | null {
  const step = navLockStep(href, steps, rules);
  return step === null ? null : `Locked: ${step.title} to unlock`;
}

export function isStepComplete(steps: CreatorOnboardingStep[], id: CreatorOnboardingStepId): boolean {
  const step = steps.find((s) => s.id === id);
  return step ? step.completed || step.skipped : false;
}

/**
 * Pathnames an un-onboarded creator is NEVER bounced off by
 * {@link creatorOnboardingBounce}, derived from `CREATOR_UNGATEABLE_PATHS`.
 *
 * `ACCOUNTS_SURFACE_PATHNAME` is REMOVED from that set here, and the asymmetry
 * is deliberate. It is ungateable because gating it padlocks the creator's
 * landing page — a total lockout. It is NOT bounce-exempt because bouncing
 * lands them on `/roadmap`, which is itself ungateable, so there is no lockout
 * to prevent: it is a redirect to a page that always works. The two questions
 * have the same answer for every other entry and opposite answers for this one.
 *
 * Nothing is bounce-exempt because a creator "needs" it mid-onboarding — the
 * `nextStep` rule in `creatorOnboardingBounce` covers that, from live data.
 * These are the escape hatches: settings (log out, change email, the home of
 * the Discord step, and the partner-call booking card) and pricing (buy your
 * way out).
 */
export const CREATOR_ONBOARDING_BOUNCE_EXEMPT: readonly string[] =
  CREATOR_UNGATEABLE_PATHS.filter((p) => p !== ACCOUNTS_SURFACE_PATHNAME);

/**
 * One sentence explaining a bounce, for the `?from=` the roadmap page receives.
 *
 * ⛳ WHY THIS EXISTS (2026-09-06). The bounce is correct and stays — /roadmap
 * always works, so it is a redirect and not a lockout. It was SILENT, and that
 * is the defect. Measured on the QA lanes: `goto /credits` landed on /roadmap,
 * `goto /posts/create?tab=campaigns` landed on /roadmap, both with no message,
 * no toast and no explanation. Worse, neither sidebar row carries a "Locked:"
 * caption the way Inspiration/Editing/Analytics/Portfolio/Finances do — and
 * `/posts/create` can never carry one, because it is in
 * `CREATOR_UNGATEABLE_PATHS` and so no nav rule can name it. So a creator
 * clicks a link that looks live, and the app quietly puts them back.
 *
 * A name when we have one, an honest generic line when we do not. The label
 * comes from `CREATOR_GATEABLE_ROUTES`, the same catalogue the admin gating
 * screen shows, so the wording a creator reads matches the wording an admin
 * chose. That catalogue deliberately excludes ungateable paths, which is why
 * the fallback is not a bug: `/posts/create` will never be in it.
 *
 * Returns null for an absent, empty or non-path `from`, so a hand-typed or
 * stale query renders nothing rather than an odd sentence. Only the PATHNAME
 * is considered — a `from` carrying a query is matched on its path.
 */
export function creatorBounceNotice(from: string | null | undefined): string | null {
  if (typeof from !== "string") return null;
  const raw = from.trim();
  const pathname = raw.split(/[?#]/)[0] ?? "";
  // Must look like an in-app path. Rejects "", "javascript:…", "//evil.example"
  // and anything not starting with a single slash — this string reaches the
  // page from the URL bar, so it is untrusted input even though it is only read.
  if (!pathname.startsWith("/") || pathname.startsWith("//")) return null;

  // ⚠️ THE QUERY IS PART OF THE KEY, AND COLLAPSING IT IS A REAL BUG.
  // `CREATOR_GATEABLE_ROUTES` holds `ACCOUNTS_SURFACE_PATH`
  // ("/posts/create?accounts=1", the accounts MODAL, which is gateable) while
  // `ACCOUNTS_SURFACE_PATHNAME` ("/posts/create", the page under it) is
  // UNGATEABLE — the asymmetry `CREATOR_UNGATEABLE_PATHS`' docblock calls
  // load-bearing. Stripping the query off the CATALOGUE side would label a
  // bounce off the page with the modal's name, which is the one confusion this
  // sentence exists to avoid.
  //
  // So: an exact match first (the modal), then a pathname match against only
  // those entries that carry no query of their own (every other row).
  const label =
    CREATOR_GATEABLE_ROUTES.find((r) => r.href === raw)?.label ??
    CREATOR_GATEABLE_ROUTES.find(
      (r) => !/[?#]/.test(r.href) && r.href === pathname,
    )?.label;

  return label
    ? `${label} unlocks when you finish setting up. Here is what is left.`
    : "That page unlocks when you finish setting up. Here is what is left.";
}

/**
 * Is this creator's onboarding still outstanding?
 *
 * ⚠️ A PREDICATE OVER LIVE DATA, NEVER A STORED FLAG. `User.onboardingCompleted`
 * is NOT an input and must never become one: it is flipped by
 * `PATCH /api/user/onboarding-complete` the first time a creator loads the app,
 * so it says "we showed them the product", not "they finished the six steps".
 * The owner hit exactly that drift — a flagged-complete account with nothing
 * connected. `nextStep` is the first non-skipped, non-optional, incomplete step
 * (see `buildCreatorOnboardingRoadmap`), so this re-reads the six predicates
 * every time and cannot go stale.
 *
 * A `skipped` step (no Discord configured on this deployment) and an `optional`
 * one (Discord could not be checked; `publish`) are both excluded from
 * `nextStep` by construction, so neither can trap anybody here.
 */
export function creatorOnboardingUnfinished(
  roadmap: Pick<CreatorOnboardingRoadmap, "nextStep">,
): boolean {
  return roadmap.nextStep !== null;
}

/**
 * Where an authenticated CREATOR on `pathname` should be sent, or null to leave
 * them where they are.
 *
 * Owner, 2026-08-26: *"when the user whos not onboarded yet or hasnt completed
 * it yet logs in they should land on onboarding page, after they finish
 * onboarding the onboarding page will go away"*. `null` once
 * `creatorOnboardingUnfinished` is false IS the page going away — there is no
 * second flag to clear and nothing to un-set.
 *
 * ⚠️ THIS IS CHROME, NOT A SECURITY BOUNDARY. It runs in `AppLayout` on the
 * client. Every gated page keeps its own server-side `redirectIfCreatorNavLocked`
 * check, which a direct URL cannot bypass. Do not delete one because this
 * exists.
 *
 * ═══ WHY IT CANNOT TRAP ANYONE ══════════════════════════════════════════════
 * Three escapes, in order, and each closes a specific dead end:
 *
 *   1. ALREADY THERE — `/roadmap` never bounces to itself (a redirect loop).
 *   2. THE NEXT STEP'S OWN PAGE — a creator is never bounced off the page
 *      their outstanding step sends them to. This is what makes it safe to
 *      bounce them off `/posts/create` at all: that pathname is the
 *      destination of BOTH the `accounts` step (the modal) and the `plan` step
 *      (the planner), so a blanket bounce would make those two steps
 *      impossible to complete — a permanent wall, from their own CTA. Compared
 *      on PATHNAME because a step href carries a query (`?accounts=1`,
 *      `?tab=planner`) and `usePathname` does not.
 *   3. THE ESCAPE HATCHES — {@link CREATOR_ONBOARDING_BOUNCE_EXEMPT}.
 */
export function creatorOnboardingBounce(
  pathname: string,
  /**
   * `steps` + `navRules` are OPTIONAL, and absent means "bounce as before".
   * They are what escape 4 below needs; a caller that hands over only
   * `nextStep` (a re-hydrated payload, a fixture) keeps today's behaviour
   * rather than silently gaining an escape it never asked for.
   */
  roadmap: Pick<CreatorOnboardingRoadmap, "nextStep" | "mode"> &
    Partial<Pick<CreatorOnboardingRoadmap, "steps" | "navRules">>,
): string | null {
  // ═══ A MANUAL CREATOR IS NEVER BOUNCED INTO ONBOARDING (2026-09-04) ═══════
  //
  // Their steps complete from their OWN ticks, so an unfinished roadmap here
  // means "they have not clicked the checkboxes yet" — not "they have not set
  // the product up". Bouncing on that would throw a creator who has been
  // publishing for months out of the page they opened, every single navigation,
  // until they went and ticked six boxes. The roadmap is a video course for
  // them; a course does not hold the door shut.
  //
  // ⛳ THE OTHER HALF OF THE SAME RULING lives in the builder, which gives a
  // MANUAL creator an EMPTY `navRules` — so the server guard and the four
  // client surfaces stop locking at the same moment this stops bouncing. Both
  // halves are needed: this one is chrome, that one is the boundary.
  if (roadmap.mode === "MANUAL") return null;
  if (!creatorOnboardingUnfinished(roadmap)) return null;
  if (pathname === CREATOR_ROADMAP_PATH) return null;
  const nextStepPathname = (roadmap.nextStep?.href ?? "").split(/[?#]/)[0];
  if (pathname === nextStepPathname) return null;
  if (CREATOR_ONBOARDING_BOUNCE_EXEMPT.includes(pathname)) return null;
  if (isUgcDealDetailPathname(pathname)) return null;
  // ═══ 4. A STAFF WORKSPACE IS NOT CREATOR HOMEWORK ═════════════════════════
  //
  // `/editor/**` and `/va/**` are shell-less staff seats. A person who edits
  // for other creators has no UGC deal to make, no social account to connect
  // and no first video to publish, so a creator roadmap they can never satisfy
  // must not be allowed to name their own workspace as somewhere else to be.
  //
  // ⛳ BELT AND BRACES, DELIBERATELY. `AppLayout` — the only production caller
  // — already skips this whole block for those routes (`!isEditor &&
  // !isVaWorkspace`, classified in lib/route-classification.ts). This puts the
  // rule in the shared decision function too, so the exemption survives a
  // second caller: it is a TOTAL lockout when it is missing, and one prefix
  // test is cheaper than that failure.
  if (isStaffWorkspacePathname(pathname)) return null;
  // ═══ 5. THE PADLOCK AND THE BOUNCE DECIDE TOGETHER ════════════════════════
  //
  // A route the creator's own sidebar renders as OPEN must be reachable. This
  // function is CHROME (its own docblock says so); the boundary is
  // `redirectIfCreatorNavLocked`, which redirects on exactly `isNavUnlocked`
  // being false. Bouncing off MORE than the boundary refuses is the defect —
  // measured on the QA lanes as five sidebar rows with no padlock, no
  // "Locked:" caption and `aria-disabled=null` that returned the creator to
  // /roadmap on every click, and as a LITE→PRO upgrade throwing a
  // freshly-paying creator out of pages their `accounts` step had already
  // unlocked.
  //
  // ⚠️ ONLY A ROUTE THE TABLE ACTUALLY NAMES. `navLockStep` fails OPEN on a
  // route with no rule, so reading it bare here would exempt every ungated
  // pathname in the product and turn the landing rule off. An explicit rule is
  // the product SAYING "this page needs step X"; when X is satisfied the page
  // is earned, and taking it back is the dead end. A route with no rule keeps
  // bouncing exactly as before.
  const navRules = roadmap.navRules;
  if (
    roadmap.steps !== undefined &&
    navRules !== undefined &&
    Object.prototype.hasOwnProperty.call(navRules, pathname) &&
    isNavUnlocked(pathname, roadmap.steps, navRules)
  ) {
    return null;
  }
  return CREATOR_ROADMAP_PATH;
}

/**
 * A shell-less STAFF workspace pathname — the editor seat or the VA seat.
 *
 * Mirrors `classifyRoute`'s `isEditor` / `isVaWorkspace` rule (exact match or
 * a trailing slash, so `/editors` — the public pitch — and `/validate` are NOT
 * caught). Kept local rather than imported because this module is the pure,
 * client-safe half of the roadmap and imports nothing from the route layer.
 */
function isStaffWorkspacePathname(pathname: string): boolean {
  for (const root of ["/editor", "/va"]) {
    if (pathname === root || pathname.startsWith(`${root}/`)) return true;
  }
  return false;
}

/**
 * ⛳ A CREATOR IS NEVER BOUNCED OFF ONE OF THEIR OWN UGC DEALS — added
 * 2026-08-31, and it exists because of that day's boosting ruling.
 *
 * ⚠️ THE DEAD END THIS CLOSES, WHICH WAS UNREACHABLE UNTIL THAT DAY. Boosting
 * used to REQUIRE a booked partner call, so `fulfilment: BOOSTED` implied
 * `partnerCallBookedAt` and the `partner-call` step was satisfied the moment it
 * became applicable. The owner reversed that (*"boosted status ... doesnt
 * depend on jumping on a call"*): pressing Boost now charges and flips
 * `fulfilment` immediately, so BOOSTED-with-no-call is an ordinary state.
 *
 * The consequence, seen on the dev server: a FULLY ONBOARDED creator pressed
 * Boost and was thrown out of the deal they had just paid for, back into
 * onboarding — because `partner-call` re-armed and re-opened `nextStep`. That
 * is precisely the "your purchase is stuck" reading the ruling set out to
 * delete, delivered by a redirect instead of a badge.
 *
 * ⚠️ ITS ORIGINAL CAUSE IS GONE, AND THE EXEMPTION STILL STANDS. The re-arming
 * described above cannot happen any more: the "partner-call" step was removed
 * on 2026-09-01 (owner: *"dont make this a step for onboarding"*), so pressing
 * Boost no longer re-opens `nextStep` at all. This is KEPT anyway, and
 * deliberately — it is a correct rule on its own terms (a creator is never
 * thrown off a deal they own), it is what the owner asked for on 2026-08-31,
 * and removing it would re-arm the identical dead end for any FUTURE step that
 * can flip back to incomplete. Deleting it would be trading a live safety net
 * for nothing.
 *
 * ⛔ IT DOES NOT WEAKEN THE ACCOUNT GATE, AND MUST NOT BE WIDENED UNTIL IT
 * DOES. `NAV_RULES[ACCOUNTS_SURFACE_PATH]` no longer names "partner-call"
 * (a rule can only name a step, and the step is gone), but the enforcement
 * that mattered is untouched: `campaign-bind-guard.ts` →
 * `isAdminControlledConnect` (lib/connected-account/admin-connect-policy.ts)
 * still refuses the creator's own OAuth bind on a BOOSTED deal. This exemption
 * changes ONE thing: the creator can stay on the deal page and read the
 * booking prompt that tells them what happens next. Exempting the ACCOUNTS
 * surface here would hand them the connect grid instead, which is the defect,
 * not the fix.
 */
export function isUgcDealDetailPathname(pathname: string): boolean {
  // `/campaigns/<id>` only — not `/campaigns`, and not a deeper sub-route.
  const rest = pathname.startsWith("/campaigns/") ? pathname.slice("/campaigns/".length) : null;
  return rest !== null && rest.length > 0 && !rest.includes("/");
}
