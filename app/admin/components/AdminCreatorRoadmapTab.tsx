"use client";

/**
 * Admin → Creator Roadmap. The owner's authoring surface for the roadmap a
 * CREATOR follows onto Ripple (owner, verbatim: *"allow me to change onboarding
 * steps for the creator side and editor side on admin panel"*, and again:
 * *"I should be able to change onboarding roadmap for creators onto ripple"*).
 *
 * ═══ WHY THIS IS HAND-WRITTEN AND `AdminEditorRoadmapTab` IS ONE LINE ════════
 *
 * Its sibling is `export { default } from "@/app/community/roadmap/page"` — a
 * re-export of the community roadmap builder, which works because the EDITOR
 * roadmap is an org-scoped database model with full CRUD, and a platform admin
 * resolves to the platform org.
 *
 * The creator roadmap cannot be that, twice over:
 *
 *   1. It is PLATFORM-WIDE and has no org. Reusing the org-scoped `RoadmapStep`
 *      table for it would be the same mis-scoping that broke the editor course.
 *   2. Its steps are PREDICATES OVER LIVE STATE, not rows. "Connect your
 *      accounts" is a count of live `ConnectedAccount`s; "Join the Ripple
 *      Discord" is a guild membership check with its own fail-open handling. A
 *      step typed into a form has nothing to evaluate, so it could never
 *      complete — and since these steps gate routes, every creator would be
 *      permanently stuck. There is therefore NO "add step" here, on purpose.
 *
 * So this edits CONTENT over a code-owned step set. See
 * lib/creator/onboarding-roadmap-overrides.ts for the full boundary.
 *
 * ═══ NO ADMIN-SPECIFIC API ══════════════════════════════════════════════════
 *
 * The overrides live in one `Json` column on the `SiteSettings` singleton, so
 * this reads and writes the EXISTING `/api/admin/settings` GET/PATCH — already
 * behind `requireAdmin()`, already in the impersonation route classification.
 * A new route would have bought nothing but a second auth surface to get wrong.
 *
 * Visual language: the CURRENT radius vocabulary (12 card / 8 control — see
 * __tests__/radius-vocabulary-guard.test.ts), hairline cards, Inter micro-caps
 * labels, typographic status (7px square dot), no filled pills, no
 * `animate-spin`. It was authored while `--radius` was globally collapsed to
 * 0, so every box here spelled no `rounded-*` at all; when the vocabulary was
 * restored these surfaces kept square corners while the rest of the product
 * moved on. Controls take `text-control`, not `text-body-sm` — a control sits
 * BELOW the content it acts on.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Link as LinkIcon,
  Route as RouteIcon,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { SelectField } from "@/components/ui/SelectField";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  LessonAttachmentSlot,
  type UploadProgress,
} from "@/components/community/LessonAttachmentSlot";
import { uploadLessonFile } from "@/lib/upload/lesson-upload";
import { isUploadCancelled } from "@/lib/upload/multipart-upload";
import {
  creatorRoadmapStepDefaults,
  defaultCreatorNavRules,
  isCreatorRoadmapStepToggleable,
  navLockReason,
  resolveCreatorNavRules,
  CREATOR_GATEABLE_ROUTES,
  CREATOR_UNGATEABLE_PATHS,
  type CreatorOnboardingStep,
  type CreatorOnboardingStepId,
} from "@/lib/creator/onboarding-roadmap-shared";
import {
  CREATOR_ROADMAP_DESCRIPTION_MAX,
  CREATOR_ROADMAP_TITLE_MAX,
  isSafeRoadmapHref,
  isSafeRoadmapMediaUrl,
  parseCreatorRoadmapOverrides,
  type CreatorRoadmapOverrides,
  type CreatorRoadmapStepOverride,
} from "@/lib/creator/onboarding-roadmap-overrides";
import { adminPlatformScopeHeader } from "@/lib/community/admin-platform-scope";

// ─── V2.1 recipe constants, spelled the same way the roadmap builder spells
//     them (app/community/roadmap/page.tsx) so the two tabs read as siblings
//     rather than as two products. ────────────────────────────────────────────
const CARD = "rounded-xl border border-[var(--hairline)] bg-[var(--surface)]";
const INPUT = "glass-input h-9 w-full px-3 text-body-sm";
const MICRO = "text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted";
// Raw step ids and route paths are technical strings, so they alone stay mono.
const MICRO_ID = "font-mono text-micro uppercase text-themed-muted";
const HELP = "text-body-sm text-themed-muted";
const BTN_PRIMARY =
  "inline-flex h-9 items-center gap-1.5 rounded-md border border-[var(--accent-fill-border)] bg-[var(--color-primary)] px-4 text-control font-medium text-[var(--color-primary-foreground)] transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)] active:translate-y-px disabled:opacity-50";
const BTN_SECONDARY =
  "inline-flex h-9 items-center gap-1.5 rounded-md border border-[var(--border-strong)] px-3 text-control text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] active:translate-y-px disabled:opacity-50";
const ICON_BTN =
  "inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md text-themed-muted transition-colors duration-state ease-state hover:text-themed disabled:opacity-30 disabled:hover:text-themed-muted";

/** One outbound link on a lesson — the `resources` JSON array's element shape. */
interface LessonLink {
  label: string;
  url: string;
}

interface LessonOpt {
  id: string;
  title: string;
  courseId: string;
  courseTitle: string;
  moduleTitle: string;
  /** The org whose library this lesson lives in — shown so a foreign one reads as foreign. */
  orgName: string;
  /**
   * TRUE iff this lesson is in the PLATFORM org, which is the only place a
   * roadmap step can point at. `resolveCreatorStepMedia` scopes by platform org
   * and renders anything else as no material at all, so a lesson with this
   * false is listed but NOT selectable — adopt its course first.
   */
  isPlatformOrg: boolean;
  /** "Video · PDF · 2 links" — what a creator would actually get. */
  summary: string;
  /** No video, PDF, text or attachments: nothing to show a creator. */
  isEmpty: boolean;
  hasVideo: boolean;
  hasPdf: boolean;
  /** The lesson's written notes, so the step editor can edit them in place. */
  textContent: string;
  /** The lesson's own outbound links. PLURAL — `resources` is an array. */
  links: LessonLink[];
}

/** One course in the admin's whole-platform view, for the adopt action. */
interface CourseOpt {
  id: string;
  title: string;
  orgName: string;
  isPlatformOrg: boolean;
  lessonCount: number;
}

interface RawLesson {
  id: string;
  title: string;
  hasVideo?: boolean;
  hasPdf?: boolean;
  hasText?: boolean;
  isEmpty?: boolean;
  textContent?: string | null;
  resources?: unknown;
  orgResources?: { kind?: string }[];
}

/** The `resources` column is `Json` — take only well-formed {label,url} pairs. */
function lessonLinks(raw: unknown): LessonLink[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    if (typeof r !== "object" || r === null) return [];
    const { label, url } = r as { label?: unknown; url?: unknown };
    if (typeof label !== "string" || typeof url !== "string") return [];
    if (label.length === 0 || url.length === 0) return [];
    return [{ label, url }];
  });
}

function lessonSummary(l: RawLesson): string {
  const parts: string[] = [];
  if (l.hasVideo) parts.push("Video");
  if (l.hasPdf) parts.push("PDF");
  if (l.hasText) parts.push("Notes");

  const ownLinks = Array.isArray(l.resources) ? l.resources.length : 0;
  const attached = l.orgResources ?? [];
  const attachedLinks = attached.filter((r) => r.kind === "LINK").length;
  const files = attached.length - attachedLinks;
  const links = ownLinks + attachedLinks;

  if (files > 0) parts.push(`${files} file${files === 1 ? "" : "s"}`);
  if (links > 0) parts.push(`${links} link${links === 1 ? "" : "s"}`);
  return parts.length > 0 ? parts.join(" · ") : "Empty";
}

/** The 7px square dot + micro-caps label. V2.1 status, never a filled pill. */
function StatusDot({ tone, children }: { tone: string; children: React.ReactNode }) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em]"
      style={{ color: tone }}
    >
      <span aria-hidden="true" className="h-[7px] w-[7px]" style={{ backgroundColor: tone }} />
      {children}
    </span>
  );
}

type StepTextField = "title" | "description" | "href";

/**
 * Immutably set one SCALAR field of one step's override, or DELETE it when
 * cleared.
 *
 * ⛳ `lessonIds` IS EXCLUDED ON PURPOSE, not forgotten. Every other override
 * field holds a string or `true`; `lessonIds` holds an ORDERED LIST, and the
 * order is behaviour (owner, 2026-09-05: the second lesson *"unlocks when the
 * first is finished"*). Writing it through a setter whose value is
 * `string | true | undefined` would have to cast the list past the compiler,
 * which is exactly how the two lesson fields would come to disagree. The
 * ordered picker gets its own setter.
 */
function withStepField(
  overrides: CreatorRoadmapOverrides,
  id: CreatorOnboardingStepId,
  field: Exclude<keyof CreatorRoadmapStepOverride, "lessonIds">,
  value: string | true | undefined,
): CreatorRoadmapOverrides {
  const steps = { ...(overrides.steps ?? {}) };
  const step: CreatorRoadmapStepOverride = { ...(steps[id] ?? {}) };
  if (value === undefined) {
    delete step[field];
  } else if (field === "optional" || field === "hidden") {
    step[field] = true;
  } else {
    step[field] = value as string;
  }
  // An override with no fields left is not an override. Dropping the whole
  // entry is what makes "reset the last edited field" indistinguishable from
  // "this step was never touched" — which is exactly what reset has to mean.
  if (Object.keys(step).length === 0) {
    delete steps[id];
  } else {
    steps[id] = step;
  }
  const next: CreatorRoadmapOverrides = { ...overrides };
  if (Object.keys(steps).length === 0) delete next.steps;
  else next.steps = steps;
  return next;
}

/**
 * THE ONE WELCOME VIDEO — the single writer of `welcomeLessonId`.
 *
 * Owner, 2026-09-16: *"replace all the entire onboarding vids with just this
 * video ... and get rid of all the other onboarding videos"*. So a step carries
 * no material at all any more, and the product has exactly one video: the one
 * this field names. Clearing it removes the field rather than storing an empty
 * string, the same one-meaningful-value convention every other override uses,
 * so an untouched deployment stores nothing.
 */
function withWelcomeLesson(
  overrides: CreatorRoadmapOverrides,
  lessonId: string | null,
): CreatorRoadmapOverrides {
  const next: CreatorRoadmapOverrides = { ...overrides };
  if (lessonId) next.welcomeLessonId = lessonId;
  else delete next.welcomeLessonId;
  return next;
}

/** Reorder by moving one step up or down, storing the FULL resulting order. */
function withMovedStep(
  overrides: CreatorRoadmapOverrides,
  current: CreatorOnboardingStep[],
  index: number,
  delta: -1 | 1,
): CreatorRoadmapOverrides {
  const target = index + delta;
  if (target < 0 || target >= current.length) return overrides;
  const ids = current.map((s) => s.id);
  const [moved] = ids.splice(index, 1);
  ids.splice(target, 0, moved);
  return { ...overrides, order: ids };
}

export default function AdminCreatorRoadmapTab() {
  const defaults = useMemo(() => creatorRoadmapStepDefaults(), []);

  /**
   * "loading" | "ok" | "failed", and the third state is the whole point.
   *
   * ⚠️ THE EDITOR IS ONLY RENDERED IN "ok". A failed read used to leave `saved`
   * and `draft` at `{}`, which renders the CODE DEFAULTS in editable inputs —
   * visually indistinguishable from "nothing has ever been saved". An admin who
   * then changed one title and hit save wrote a whole blob built from defaults
   * and destroyed every override already stored. A fallback that looks exactly
   * like real data is what invites that overwrite, so there is no fallback:
   * when the saved state is unknown, the form does not exist.
   */
  const [readState, setReadState] = useState<"loading" | "ok" | "failed">("loading");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState(false);
  /**
   * The blob the server last confirmed. Two jobs: the dirty/discard baseline,
   * and the optimistic-concurrency token sent back on save so the server can
   * refuse a stale write.
   */
  const [saved, setSaved] = useState<CreatorRoadmapOverrides>({});
  const [draft, setDraft] = useState<CreatorRoadmapOverrides>({});
  /**
   * The persist-on-attach chain for the welcome video. Upload used to only
   * edit `draft`, so the player stayed hidden until the admin remembered
   * Save roadmap. Writes are serial so two fast picks cannot 409 each other
   * by sending the same baseline.
   */
  const savedRef = useRef(saved);
  savedRef.current = saved;
  const welcomePersistChain = useRef(Promise.resolve());
  const [expanded, setExpanded] = useState<CreatorOnboardingStepId | null>(null);
  /** Lessons with content — what the "reuse existing material" picker offers. */
  const [lessons, setLessons] = useState<LessonOpt[]>([]);
  /**
   * EVERY lesson, empty ones included, keyed by id.
   *
   * The picker must not offer an empty lesson (a creator would see nothing),
   * but a lesson this screen JUST created is empty for the moment between
   * minting it and the first byte landing — and looking it up in the filtered
   * list during that window renders "Material missing" over material that is
   * uploading fine. Two collections, one fetch.
   */
  const [allLessons, setAllLessons] = useState<LessonOpt[]>([]);
  /** Every course in every org — the adopt list. Empty until `?scope=all` answers. */
  const [courses, setCourses] = useState<CourseOpt[]>([]);
  const [adopting, setAdopting] = useState<string | null>(null);
  const [adoptError, setAdoptError] = useState<string | null>(null);
  const [lessonsState, setLessonsState] = useState<"loading" | "ok" | "failed">("loading");
  /**
   * Bumped after any write to the library (upload, link, notes, removal) so the
   * tree is re-read and every "what is on this step" readout stays true.
   * Separate from `reloadNonce`, which also re-reads the override blob — that
   * one would throw away the admin's unsaved copy edits.
   */
  const [libraryNonce, setLibraryNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/admin/settings");
        if (!res.ok) throw new Error(`the settings request failed (${res.status})`);
        const body = await res.json();
        if (!alive) return;
        // ⚠️ A 200 IS NOT ENOUGH. An app deployed ahead of its migration
        // answers 200 with the column simply missing from the row, and reading
        // that as "no overrides" is the same trap as reading a failed request
        // as one. Only an explicitly present field counts as a real read.
        if (
          typeof body !== "object" ||
          body === null ||
          !Object.prototype.hasOwnProperty.call(body, "creatorRoadmapOverrides")
        ) {
          throw new Error("the response carried no creator roadmap settings");
        }
        const parsed = parseCreatorRoadmapOverrides(body.creatorRoadmapOverrides);
        setSaved(parsed);
        setDraft(parsed);
        setReadState("ok");
      } catch (e) {
        if (!alive) return;
        setLoadError(e instanceof Error ? e.message : "the settings request failed");
        setReadState("failed");
      }
    })();
    return () => {
      alive = false;
    };
  }, [reloadNonce]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        // `?scope=all` is the ADMIN branch: every org's courses, not just the
        // platform org's, so a course built in the wrong org can be found and
        // adopted. It carries `isPlatformOrg` per course, which is what tells
        // the picker whether a lesson is usable yet.
        const res = await fetch("/api/community/courses?scope=all", {
          headers: adminPlatformScopeHeader(),
        });
        if (!res.ok) throw new Error(`the library request failed (${res.status})`);
        const body = await res.json();
        if (!alive) return;
        const courses = (body?.courses ?? []) as {
          id?: string;
          title?: string;
          orgName?: string;
          isPlatformOrg?: boolean;
          modules?: { title?: string; lessons?: RawLesson[] }[];
        }[];
        const flat: LessonOpt[] = [];
        const courseOpts: CourseOpt[] = [];
        for (const c of courses) {
          courseOpts.push({
            id: c.id ?? "",
            title: c.title ?? "Course",
            orgName: c.orgName ?? "Ripple",
            isPlatformOrg: c.isPlatformOrg !== false,
            lessonCount: (c.modules ?? []).reduce((n, m) => n + (m.lessons?.length ?? 0), 0),
          });
          for (const m of c.modules ?? []) {
            for (const l of m.lessons ?? []) {
              flat.push({
                id: l.id,
                title: l.title,
                courseId: c.id ?? "",
                courseTitle: c.title ?? "Course",
                orgName: c.orgName ?? "Ripple",
                // An older payload with no flag is treated as the platform
                // org's — that is exactly what the pre-`?scope=all` response
                // was, so a stale deploy keeps the picker working.
                isPlatformOrg: c.isPlatformOrg !== false,
                moduleTitle: m.title ?? "Module",
                summary: lessonSummary(l),
                isEmpty: l.isEmpty === true,
                hasVideo: l.hasVideo === true,
                hasPdf: l.hasPdf === true,
                textContent: l.textContent ?? "",
                links: lessonLinks(l.resources),
              });
            }
          }
        }
        setAllLessons(flat);
        setCourses(courseOpts);
        setLessons(flat.filter((l) => !l.isEmpty));
        setLessonsState("ok");
      } catch {
        if (!alive) return;
        setLessonsState("failed");
      }
    })();
    return () => {
      alive = false;
    };
  }, [reloadNonce, libraryNonce]);

  /** Lookup for what a step is CARRYING — every lesson, empty ones included. */
  const lessonById = useMemo(
    () => new Map(allLessons.map((l) => [l.id, l])),
    [allLessons],
  );

  /** Courses a step cannot use yet, because they live in someone else's library. */
  const foreignCourses = useMemo(
    () => courses.filter((c) => !c.isPlatformOrg && c.id !== ""),
    [courses],
  );

  const reloadLibrary = useCallback(() => setLibraryNonce((n) => n + 1), []);

  /**
   * Take a course over as Ripple's own onboarding course.
   *
   * Owner, 2026-09-04: *"There are already courses, like the course 'Feature
   * Build Out for Organizations'. Repurpose that for Ripple onboarding in
   * general."* The course MOVES into the platform org — nothing is copied, so
   * every lesson keeps its id and becomes attachable to a step immediately.
   */
  const adoptCourse = useCallback(
    async (courseId: string) => {
      setAdoptError(null);
      setAdopting(courseId);
      try {
        const res = await fetch("/api/admin/creator-roadmap/adopt-course", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ courseId }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(
            (body as { error?: string } | null)?.error ??
              `the course could not be adopted (${res.status})`,
          );
        }
        // Re-read the library ONLY. `reloadNonce` would also re-read the
        // override blob and throw away unsaved copy edits.
        setLibraryNonce((n) => n + 1);
      } catch (e) {
        setAdoptError(e instanceof Error ? e.message : "the course could not be adopted");
      } finally {
        setAdopting(null);
      }
    },
    [],
  );

  /**
   * The steps as a creator would see them ordered, with the draft's copy
   * applied. Deliberately NOT `buildCreatorOnboardingRoadmap(...)` output: this
   * is an authoring list, so every step is shown even when live state would
   * skip it, and nothing here implies anything about completion.
   */
  const ordered = useMemo(() => {
    const order = draft.order;
    if (!order || order.length === 0) return defaults;
    const seen = new Set<string>();
    const out: CreatorOnboardingStep[] = [];
    for (const id of order) {
      if (seen.has(id)) continue;
      const step = defaults.find((s) => s.id === id);
      if (!step) continue;
      seen.add(id);
      out.push(step);
    }
    for (const step of defaults) if (!seen.has(step.id)) out.push(step);
    return out;
  }, [defaults, draft.order]);

  const dirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(saved),
    [draft, saved],
  );

  /** The one blocking validation: an href the creator-facing parser would drop. */
  const invalidHrefIds = useMemo(
    () =>
      Object.entries(draft.steps ?? {})
        .filter(([, o]) => o.href !== undefined && !isSafeRoadmapHref(o.href))
        .map(([id]) => id),
    [draft.steps],
  );

  const save = useCallback(async () => {
    setSaving(true);
    setSaveError(null);
    setSavedNote(false);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // The blob is sent WHOLE and replaces what is stored. That is the
          // reset mechanism: a field the owner reset is simply absent here.
          creatorRoadmapOverrides: draft,
          // ...and this is what makes whole-blob replace safe. The server
          // compares it against the CURRENT stored value and refuses the write
          // if they differ, so a save built on a stale tab cannot silently win.
          creatorRoadmapOverridesBaseline: saved,
        }),
      });
      if (res.status === 409) {
        // Legible, and the draft is deliberately kept: the admin can reload,
        // see what landed, and re-apply rather than losing what they typed.
        setSaveError(
          "Someone else changed the roadmap since this tab loaded it, so nothing was saved. Reload to see the current version.",
        );
        return;
      }
      if (!res.ok) {
        // 422 carries the gating violations the server refused. Surface the
        // server's reasons rather than a status code: the client already has
        // the same validator, so a 422 means the two disagreed and the admin
        // needs to see which rule the SERVER rejected.
        const body = await res.json().catch(() => null);
        const violations = Array.isArray(body?.violations)
          ? (body.violations as Array<{ detail?: string }>)
              .map((v) => v.detail)
              .filter((d): d is string => typeof d === "string")
          : [];
        const detail = typeof body?.error === "string" ? body.error : null;
        throw new Error(
          [detail ?? `Nothing was saved (${res.status})`, ...violations].join(" "),
        );
      }
      const body = await res.json();
      // Adopt what the SERVER stored, not what we sent — it re-runs the same
      // sanitiser, so anything it refused disappears from the form too rather
      // than sitting there looking saved.
      const parsed = parseCreatorRoadmapOverrides(body?.creatorRoadmapOverrides);
      setSaved(parsed);
      setDraft(parsed);
      setSavedNote(true);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "Could not save");
    } finally {
      setSaving(false);
    }
  }, [draft, saved]);

  /**
   * THE WELCOME VIDEO GOES LIVE ON ATTACH. Owner, 2026-09-17: attached the
   * file on production and still did not see it — because attach only wrote
   * `draft`, and `resolveCreatorWelcomeVideo` reads SiteSettings. Persist
   * onto the last confirmed blob so unsaved copy edits on other fields stay
   * dirty, and a later Save cannot 409 this write.
   */
  const persistWelcomeLesson = useCallback((lessonId: string | null) => {
    const run = async () => {
      const baseline = savedRef.current;
      const payload = withWelcomeLesson(baseline, lessonId);
      if (JSON.stringify(payload) === JSON.stringify(baseline)) return;
      setSaving(true);
      setSaveError(null);
      setSavedNote(false);
      try {
        const res = await fetch("/api/admin/settings", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            creatorRoadmapOverrides: payload,
            creatorRoadmapOverridesBaseline: baseline,
          }),
        });
        if (res.status === 409) {
          setSaveError(
            "Someone else changed the roadmap since this tab loaded it, so the welcome video was not saved. Reload to see the current version.",
          );
          return;
        }
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          const detail = typeof body?.error === "string" ? body.error : null;
          throw new Error(detail ?? `Nothing was saved (${res.status})`);
        }
        const body = await res.json();
        const parsed = parseCreatorRoadmapOverrides(body?.creatorRoadmapOverrides);
        savedRef.current = parsed;
        setSaved(parsed);
        // A newer pick may already sit in draft. Do not write this response
        // over it — the queued persist for that pick is next.
        setDraft((d) =>
          (d.welcomeLessonId ?? null) === lessonId
            ? withWelcomeLesson(d, parsed.welcomeLessonId ?? null)
            : d,
        );
        setSavedNote(true);
      } catch (e) {
        setSaveError(e instanceof Error ? e.message : "Could not save");
      } finally {
        setSaving(false);
      }
    };
    welcomePersistChain.current = welcomePersistChain.current.then(run, run);
    return welcomePersistChain.current;
  }, []);

  const setField = useCallback(
    (id: CreatorOnboardingStepId, field: StepTextField, raw: string, codeDefault: string) => {
      setSavedNote(false);
      // Typing the code default back in, or emptying the box, IS a reset. The
      // owner should not have to find a button to undo a keystroke.
      const value = raw.trim().length === 0 || raw === codeDefault ? undefined : raw;
      setDraft((d) => withStepField(d, id, field, value));
    },
    [],
  );

  const toggle = useCallback((id: CreatorOnboardingStepId, field: "optional" | "hidden", on: boolean) => {
    setSavedNote(false);
    setDraft((d) => withStepField(d, id, field, on ? true : undefined));
  }, []);

  // ── Feature gating ─────────────────────────────────────────────────────────

  /** The effective table for the CURRENT draft, plus why anything was refused. */
  const gating = useMemo(
    () => resolveCreatorNavRules(draft.navRules, ordered),
    [draft.navRules, ordered],
  );

  const setGate = useCallback(
    (route: string, stepId: CreatorOnboardingStepId, on: boolean) => {
      setSavedNote(false);
      setDraft((d) => {
        const effective = resolveCreatorNavRules(d.navRules, ordered).rules;
        const currentForRoute = d.navRules?.[route] ?? effective[route] ?? [];
        const next = on
          ? [...currentForRoute.filter((id) => id !== stepId), stepId]
          : currentForRoute.filter((id) => id !== stepId);
        const rules = { ...(d.navRules ?? {}), [route]: next };
        // Back to exactly the code rule for this route ⇒ drop the entry, so
        // "put it back how it was" leaves no override behind. Same reset shape
        // as every copy field on this screen.
        const codeRule = defaultCreatorNavRules()[route] ?? [];
        if (
          next.length === codeRule.length &&
          next.every((id, i) => id === codeRule[i])
        ) {
          delete rules[route];
        }
        const out = { ...d };
        if (Object.keys(rules).length === 0) delete out.navRules;
        else out.navRules = rules;
        return out;
      });
    },
    [ordered],
  );

  if (readState === "loading") {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <RippleLoader
          variant="inline"
          hideLabel
          color="current"
          label="Loading"
          size={24}
          className="text-themed-dim"
        />
      </div>
    );
  }

  /**
   * ⚠️ NO EDITOR WITHOUT A READ. Rendering the code defaults here would look
   * exactly like a roadmap nobody has customised, and the first save would
   * replace the stored overrides with a blob built from defaults. So the tab
   * says what happened and offers a retry, and there is nothing to type into.
   */
  if (readState === "failed") {
    return (
      <div className="mx-auto max-w-4xl px-6 py-8">
        <PageHeader className="mb-8" icon={RouteIcon} title="Creator Roadmap" />
        <div className={`${CARD} px-4 py-4`}>
          <StatusDot tone="var(--color-danger)">Not loaded</StatusDot>
          <p className={`mt-3 text-body-sm text-themed`}>
            The saved creator roadmap could not be loaded, so it cannot be edited right
            now.
          </p>
          <p className={`mt-2 ${HELP}`}>
            Nothing is broken for creators: they keep seeing the roadmap that is already
            saved. Editing is blocked here only because saving without knowing the current
            version would overwrite it.
          </p>
          {loadError !== null && <p className={`mt-3 ${MICRO}`}>Reason: {loadError}</p>}
          <button
            type="button"
            className={`${BTN_SECONDARY} mt-4`}
            onClick={() => {
              setLoadError(null);
              setReadState("loading");
              setReloadNonce((n) => n + 1);
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Try again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-6 py-8">
      <PageHeader
        className="mb-8"
        icon={RouteIcon}
        title="Creator Roadmap"
        description="Edit the onboarding checklist every creator sees when they join Ripple. Changes apply platform wide, straight away."
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              className={BTN_SECONDARY}
              disabled={!dirty || saving}
              onClick={() => {
                setDraft(saved);
                setSaveError(null);
                setSavedNote(false);
              }}
            >
              Discard changes
            </button>
            <button
              type="button"
              className={BTN_PRIMARY}
              disabled={
                !dirty || saving || invalidHrefIds.length > 0 || gating.violations.length > 0
              }
              onClick={save}
            >
              {saving ? "Saving" : "Save roadmap"}
            </button>
          </div>
        }
      />

      {/* What an admin can and cannot change here, said once, up front. This is
          not decoration: without it the missing "add step" button and the
          locked toggles read as bugs. */}
      <div className={`${CARD} mb-6 px-4 py-3`}>
        <p className={MICRO}>What you can change</p>
        <p className={`mt-2 ${HELP}`}>
          The wording, the link and the order of each step. Every step is always
          shown to creators in this order, and the copy here is what they read.
        </p>
        <p className={`mt-3 ${MICRO}`}>What stays in code</p>
        <p className={`mt-2 ${HELP}`}>
          Whether a step counts as done, and which pages a step locks. Those are
          live checks against a creator&apos;s real account, so they cannot be
          typed into a form. For the same reason there is no way to add a step
          here: a new one could never be completed, and every creator would be
          stuck behind it forever.
        </p>
      </div>

      {/* ── THE ONBOARDING COURSE ───────────────────────────────────────────
          A step can only point at a lesson in RIPPLE'S OWN library:
          `resolveCreatorStepMedia` scopes by the platform org and renders
          anything else as no material at all. So a course built in another org
          — the owner's "Feature Build Out for Organizations" — has to be moved
          before its videos can be used, and this is the button that moves it.
          Hidden entirely when there is nothing to adopt. */}
      {foreignCourses.length > 0 && (
        <div className={`${CARD} mb-6 px-4 py-3`} data-testid="creator-roadmap-adopt">
          <p className={MICRO}>Courses in other libraries</p>
          <p className={`mt-2 ${HELP}`}>
            Adopting a course moves it into Ripple&apos;s own library and renames it
            &ldquo;Ripple onboarding&rdquo;. It stays unpublished, keeps every lesson, and
            its videos become attachable to the steps below. The org that built it loses
            it from their library, so only adopt a course Ripple owns.
          </p>
          {/* The one-way warning. Adopting a SECOND course moves a second course;
              nothing here gives the first one back, and the route detaches the
              origin org's library files so Ripple never signs a customer's PDF. */}
          <p className={`mt-2 ${HELP}`}>
            There is no way to give it back, and any files it borrowed from that
            org&apos;s resource library are unattached. Only the lessons&apos; own videos,
            PDFs and text come across.
          </p>
          {adoptError !== null && (
            <p role="alert" className="mt-2 text-body-sm text-[var(--color-danger)]">
              {adoptError}
            </p>
          )}
          <ul className="mt-3 space-y-2">
            {foreignCourses.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="min-w-0 flex-1 truncate text-body-sm text-themed">
                  {c.title}
                  <span className={`ml-2 ${MICRO}`}>
                    {c.orgName} · {c.lessonCount} lesson{c.lessonCount === 1 ? "" : "s"}
                  </span>
                </span>
                <button
                  type="button"
                  className={`${BTN_SECONDARY} shrink-0`}
                  disabled={adopting !== null}
                  onClick={() => void adoptCourse(c.id)}
                >
                  {adopting === c.id ? "Adopting" : "Adopt as the Ripple onboarding course"}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* ── THE ONE VIDEO ────────────────────────────────────────────────────
          Owner, 2026-09-16: *"replace all the entire onboarding vids with just
          this video, put it above the roadmap, and get rid of all the other
          onboarding videos"*. A step carries no material any more, so this is
          the only place a video is chosen, and `welcomeLessonId` is the only
          field that names one. It plays above the roadmap and in the
          first-visit popup — the same lesson in both, never two. */}
      <div className={`${CARD} mb-6 px-4 py-3`} data-testid="creator-roadmap-welcome">
        <p className={MICRO}>Welcome video</p>
        <p className={`mt-2 ${HELP}`}>
          The one video every creator sees: in a popup the first time they open Ripple,
          and above the roadmap for as long as they want to re-watch it. Uploading or
          picking a file saves it at once. You do not need Save roadmap for this video.
          A creator can close the popup and carry on.
        </p>
        <div className="mt-3">
          <StepMaterial
            id="welcome"
            stepTitle="Welcome to Ripple"
            lessons={lessons}
            lessonById={lessonById}
            attachedIds={draft.welcomeLessonId ? [draft.welcomeLessonId] : []}
            state={lessonsState}
            legacyMediaUrl={undefined}
            onLibraryChanged={reloadLibrary}
            onChangeIds={(ids) => {
              setSavedNote(false);
              // One video, so the LAST pick wins: choosing a second replaces the
              // first rather than queueing behind it.
              const lessonId = ids.length > 0 ? ids[ids.length - 1]! : null;
              setDraft((d) => withWelcomeLesson(d, lessonId));
              void persistWelcomeLesson(lessonId);
            }}
            onClearLegacyMediaUrl={() => {}}
          />
        </div>
      </div>

      <ol className="space-y-2">
        {ordered.map((step, index) => {
          const override = draft.steps?.[step.id] ?? {};
          const toggleable = isCreatorRoadmapStepToggleable(step.id);
          const isOpen = expanded === step.id;
          const edited = Object.keys(override).length > 0;
          const hidden = override.hidden === true && toggleable;
          const optional = override.optional === true && toggleable;
          const hrefBad = override.href !== undefined && !isSafeRoadmapHref(override.href);
          // What the row actually SHOWS. The move buttons name this and not the
          // code default, so a screen reader hears the same step the eye sees.
          const shown = override.title ?? step.title;

          return (
            <li key={step.id}>
              <div
                data-testid={`creator-roadmap-row-${step.id}`}
                className={`${CARD} px-4 py-3 transition-colors duration-state ease-state hover:border-[var(--border-strong)]`}
              >
                <div className="flex items-center gap-3">
                  <div className="-my-2 flex shrink-0 flex-col">
                    <button
                      type="button"
                      className={`${ICON_BTN} min-h-[22px]`}
                      aria-label={`Move ${shown} up`}
                      disabled={index === 0}
                      onClick={() => {
                        setSavedNote(false);
                        setDraft((d) => withMovedStep(d, ordered, index, -1));
                      }}
                    >
                      <ChevronUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      className={`${ICON_BTN} min-h-[22px]`}
                      aria-label={`Move ${shown} down`}
                      disabled={index === ordered.length - 1}
                      onClick={() => {
                        setSavedNote(false);
                        setDraft((d) => withMovedStep(d, ordered, index, 1));
                      }}
                    >
                      <ChevronDown className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left"
                    onClick={() => setExpanded(isOpen ? null : step.id)}
                    title="Edit step"
                  >
                    <span className="text-body-sm text-themed hover:underline">{shown}</span>
                    <span className={`ml-2 ${MICRO_ID}`}>{step.id}</span>
                    {edited && <span className={`ml-2 ${MICRO}`}>· Edited</span>}
                  </button>

                  <div className="flex shrink-0 items-center gap-3">
                    {hidden ? (
                      <StatusDot tone="var(--color-danger)">Hidden</StatusDot>
                    ) : optional ? (
                      <StatusDot tone="var(--color-primary)">Optional</StatusDot>
                    ) : (
                      <StatusDot tone="var(--color-success)">Required</StatusDot>
                    )}
                  </div>
                </div>

                {isOpen && (
                  <div className="mt-3 space-y-3 border-t border-[var(--hairline)] pt-3">
                    <FieldRow
                      label="Title"
                      id={step.id}
                      field="title"
                      value={override.title ?? step.title}
                      codeDefault={step.title}
                      overridden={override.title !== undefined}
                      maxLength={CREATOR_ROADMAP_TITLE_MAX}
                      onChange={setField}
                      onReset={() => setDraft((d) => withStepField(d, step.id, "title", undefined))}
                    />
                    <FieldRow
                      label="Description"
                      id={step.id}
                      field="description"
                      value={override.description ?? step.description}
                      codeDefault={step.description}
                      overridden={override.description !== undefined}
                      maxLength={CREATOR_ROADMAP_DESCRIPTION_MAX}
                      multiline
                      onChange={setField}
                      onReset={() =>
                        setDraft((d) => withStepField(d, step.id, "description", undefined))
                      }
                    />
                    <FieldRow
                      label="Link"
                      id={step.id}
                      field="href"
                      value={override.href ?? step.href}
                      codeDefault={step.href}
                      overridden={override.href !== undefined}
                      maxLength={512}
                      error={
                        hrefBad
                          ? "Use a page path starting with / or a full http(s) link"
                          : null
                      }
                      onChange={setField}
                      onReset={() => setDraft((d) => withStepField(d, step.id, "href", undefined))}
                    />
                    {toggleable ? (
                      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                        <label className={`flex items-center gap-1.5 ${MICRO}`}>
                          <input
                            type="checkbox"
                            className="h-4 w-4 rounded-sm accent-[var(--color-primary)]"
                            checked={optional}
                            onChange={(e) => toggle(step.id, "optional", e.target.checked)}
                          />
                          Optional
                        </label>
                        <label className={`flex items-center gap-1.5 ${MICRO}`}>
                          <input
                            type="checkbox"
                            className="h-4 w-4 rounded-sm accent-[var(--color-primary)]"
                            checked={hidden}
                            onChange={(e) => toggle(step.id, "hidden", e.target.checked)}
                          />
                          Hidden
                        </label>
                        <p className={HELP}>
                          Optional keeps the step visible but stops it counting towards the
                          creator&apos;s progress. Hidden removes it from the checklist.
                        </p>
                      </div>
                    ) : (
                      <div className="flex items-start gap-2">
                        <StatusDot tone="var(--color-primary)">Always required</StatusDot>
                        <p className={HELP}>
                          This step locks a page in the app, so it cannot be made optional or
                          hidden from here. Turning it off would open that page to creators who
                          have not finished the step, and nothing else would stop them.
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      {/* ── Feature gating ─────────────────────────────────────────────── */}
      <div className="mt-10">
        <p className={MICRO}>Locked features</p>
        <p className={`mt-2 ${HELP}`}>
          Choose which parts of Ripple a creator can only open once a step is done.
          Untick everything on a row to leave that feature open to everyone.
        </p>

        <ul className="mt-4 space-y-2">
          {CREATOR_GATEABLE_ROUTES.map((route) => {
            const required = gating.rules[route.href] ?? [];
            // What a creator would actually read, from the same function the
            // sidebar uses — so the preview cannot drift from the product.
            const preview = navLockReason(
              route.href,
              ordered.map((s) => ({ ...s, completed: false })),
              gating.rules,
            );
            return (
              <li
                key={route.href}
                data-testid={`creator-roadmap-gate-${route.href}`}
                className={`${CARD} px-4 py-3`}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-body-sm text-themed">{route.label}</span>
                  <span className={MICRO_ID}>{route.href}</span>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
                  {ordered.map((step) => (
                    <label key={step.id} className={`flex items-center gap-1.5 ${MICRO}`}>
                      <input
                        type="checkbox"
                        className="h-4 w-4 rounded-sm accent-[var(--color-primary)]"
                        aria-label={`Gate ${route.label} behind ${step.id}`}
                        checked={required.includes(step.id)}
                        onChange={(e) => setGate(route.href, step.id, e.target.checked)}
                      />
                      {step.id}
                    </label>
                  ))}
                </div>
                <p className={`mt-3 ${HELP}`}>
                  {preview === null
                    ? "Open to every creator."
                    : `A creator who has not finished sees: "${preview}"`}
                </p>
              </li>
            );
          })}
        </ul>

        {gating.violations.length > 0 && (
          <div
            data-testid="creator-roadmap-gate-violations"
            className={`${CARD} mt-4 border-[var(--color-danger)] px-4 py-3`}
          >
            <StatusDot tone="var(--color-danger)">Cannot save</StatusDot>
            <ul className="mt-2 space-y-1">
              {gating.violations.map((v) => (
                <li key={`${v.route}-${v.reason}`} className="text-body-sm text-themed">
                  {v.detail}
                </li>
              ))}
            </ul>
          </div>
        )}

        <p className={`mt-4 ${MICRO}`}>Always reachable</p>
        <p className={`mt-2 ${HELP}`}>
          {CREATOR_UNGATEABLE_PATHS.join(", ")} can never be locked. A creator shut out of
          those has no way back into the product, and no way to pay or get help.
        </p>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={BTN_SECONDARY}
          disabled={Object.keys(draft).length === 0 || saving}
          onClick={() => {
            setSavedNote(false);
            setDraft({});
          }}
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset everything to the code default
        </button>
        {savedNote && <StatusDot tone="var(--color-success)">Saved</StatusDot>}
        {saveError !== null && (
          <span className="text-body-sm text-[var(--color-danger)]">{saveError}</span>
        )}
        {invalidHrefIds.length > 0 && (
          <span className="text-body-sm text-[var(--color-danger)]">
            Fix the link on {invalidHrefIds.join(", ")} before saving
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * An Add-a-video row: the lesson title first, on its own line, because it is
 * what tells two rows apart (the course and module are shared by every row
 * and used to push it past the truncation point). The context goes on a
 * quieter second line. Both lines truncate; the full text stays in `title`
 * and typeahead.
 */
function lessonOption(value: string, title: string, context: string) {
  const text = `${title} · ${context}`;
  return {
    value,
    textValue: text,
    label: (
      <span className="block min-w-0" title={text}>
        <span className="block truncate">{title}</span>
        <span className="block truncate text-[11px] text-[var(--text-muted)]">{context}</span>
      </span>
    ),
  };
}

/**
 * ═══ MATERIAL, UPLOADED RIGHT HERE ══════════════════════════════════════════
 *
 * Owner, 2026-08-16: *"for attaching media to roadmap items I should be able to
 * just upload vids, pdfs, links, etc. it shouldn't just be attaching stuff in
 * ripple resources"*.
 *
 * Everything a step can carry — a video, a PDF, links, notes — lives on ONE
 * platform-org `Lesson`, which already holds all four at once. This block is
 * the admin's view of that lesson, and it never says the word "lesson": the
 * container is minted on demand by `POST /api/admin/creator-roadmap/material`
 * the first time the admin attaches anything, and every write after that is the
 * EXISTING course-lesson API (`uploadLessonFile`, `PATCH .../lessons/[id]`)
 * carrying the admin platform-scope header. No second upload pipeline, no
 * second storage path, no schema change.
 *
 * ═══ WHAT HAPPENS WHEN AN UPLOAD FAILS ══════════════════════════════════════
 *
 * The upload routes are lesson-scoped, so the lesson has to exist BEFORE the
 * bytes move — there is no other available order. If the transfer then fails or
 * is cancelled, that lesson is empty and attached to nothing, so it is DELETED
 * and the step is left exactly as it was. A lesson that already existed is
 * never deleted on a failure: it may hold other content, and it may be attached
 * to another step.
 *
 * ═══ WHAT "REMOVE" MEANS, IN TWO PLACES ═════════════════════════════════════
 *
 *  · Removing the VIDEO / PDF / a LINK / the NOTES edits the lesson itself —
 *    every step using it loses that piece, which is the honest meaning of
 *    deleting shared content.
 *  · "Remove material from this step" only DETACHES. The lesson survives in
 *    Ripple's library, because it may well be attached to another step and
 *    because an admin clearing one step should never silently destroy content.
 *    Said out loud in the UI rather than left to be discovered.
 */
/**
 * ONE STEP'S MATERIAL: the ORDERED LIST of lessons on it, plus a full editor
 * for whichever one is selected.
 *
 * Owner, 2026-09-05, on the renamed credits step: *"have both the credits video
 * and the boosted video under that"*, and *"the second unlocks when the first
 * is finished"*. So the picker is an ORDERED MULTI-SELECT: the list decides
 * both what plays and in what sequence, and moving a row up changes what a
 * creator has to watch next.
 *
 * ⛳ THE EDITOR BELOW STILL EDITS EXACTLY ONE LESSON, AND THAT IS DELIBERATE.
 * A video slot, a PDF slot, one notes box and one link list are the shape of a
 * `Lesson`, not of a step. Making them edit "the step" would have to invent an
 * answer to "which lesson does this upload go on", so instead the list carries
 * a selection and the editor names the lesson it is editing.
 */
function StepMaterial({
  id,
  stepTitle,
  lessons,
  lessonById,
  attachedIds,
  state,
  legacyMediaUrl,
  onChangeIds,
  onClearLegacyMediaUrl,
  onLibraryChanged,
}: {
  /** Test-id prefix only. "welcome" since 2026-09-16; steps carry no material. */
  id: string;
  /** What the admin sees this called — the minted lesson's title. */
  stepTitle: string;
  /** Lessons that already have content, for the reuse picker. */
  lessons: LessonOpt[];
  /** EVERY lesson, empty ones included — what an attachment resolves through. */
  lessonById: Map<string, LessonOpt>;
  /** This step's lessons, in the order a creator must watch them. */
  attachedIds: string[];
  state: "loading" | "ok" | "failed";
  /**
   * A URL saved by the retired MEDIA paste box. See the removal note below —
   * it can be removed here, but there is no way to add a new one.
   */
  legacyMediaUrl: string | undefined;
  onChangeIds: (ids: string[]) => void;
  onClearLegacyMediaUrl: () => void;
  onLibraryChanged: () => void;
}) {
  const [videoUpload, setVideoUpload] = useState<UploadProgress>(null);
  const [pdfUpload, setPdfUpload] = useState<UploadProgress>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [linkLabel, setLinkLabel] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [showPicker, setShowPicker] = useState(false);
  /**
   * WHICH lesson the editor below is editing, by id rather than by index.
   * An index would silently re-point at a different lesson the moment the list
   * is reordered — which is the one thing this list exists to let an admin do.
   */
  const [editingId, setEditingId] = useState<string | null>(null);
  const selectedId =
    editingId !== null && attachedIds.includes(editingId) ? editingId : (attachedIds[0] ?? undefined);
  const attached = selectedId ? lessonById.get(selectedId) : undefined;
  const [notes, setNotes] = useState(attached?.textContent ?? "");

  /** Append a lesson, keeping the list a set — a repeat could never unlock. */
  const attachLesson = (lessonId: string) => {
    setEditingId(lessonId);
    if (attachedIds.includes(lessonId)) return;
    onChangeIds([...attachedIds, lessonId]);
  };

  // Adopt the server's copy whenever the library is re-read OR the selection
  // moves, so a note saved in one place is not shadowed by a stale local draft
  // and switching lesson does not carry the previous one's notes across.
  useEffect(() => setNotes(attached?.textContent ?? ""), [attached?.textContent, selectedId]);

  const dangling = !!selectedId && !attached && state === "ok";
  const links = attached?.links ?? [];

  /**
   * The lesson this step's material lives on, minting one if the step has none.
   * `created` tells the caller whether a failure afterwards is safe to clean up.
   */
  async function ensureLesson(): Promise<{ lessonId: string; created: boolean }> {
    if (selectedId) return { lessonId: selectedId, created: false };
    const res = await fetch("/api/admin/creator-roadmap/material", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: stepTitle }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new Error(
        typeof body?.error === "string"
          ? body.error
          : `Could not create somewhere to put this (${res.status})`,
      );
    }
    const body = await res.json();
    if (typeof body?.lessonId !== "string") {
      throw new Error("The server did not say where to put this");
    }
    return { lessonId: body.lessonId, created: true };
  }

  /** PATCH the backing lesson through the existing course API. */
  async function patchLesson(lessonId: string, patch: Record<string, unknown>) {
    const res = await fetch(`/api/community/courses/lessons/${lessonId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...adminPlatformScopeHeader() },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new Error(
        typeof body?.error === "string" ? body.error : `The change was not saved (${res.status})`,
      );
    }
  }

  /** Best-effort cleanup of a lesson this block created and never filled. */
  async function discardLesson(lessonId: string) {
    await fetch(`/api/community/courses/lessons/${lessonId}`, {
      method: "DELETE",
      headers: adminPlatformScopeHeader(),
    }).catch(() => undefined);
  }

  async function uploadFile(file: File, kind: "video" | "pdf") {
    const setUpload = kind === "video" ? setVideoUpload : setPdfUpload;
    const controller = new AbortController();
    setUpload({ pct: 0, controller });
    setError(null);
    let minted: string | null = null;
    // Set once the bytes are durably in storage. Tracked so a failure in the
    // ATTACH below is reported as its own thing rather than folded into "the
    // upload failed" — storage is already billed for that object.
    let uploadedPath: string | null = null;
    try {
      const { lessonId, created } = await ensureLesson();
      if (created) minted = lessonId;
      const { path } = await uploadLessonFile(lessonId, file, kind, {
        signal: controller.signal,
        onProgress: (pct) => setUpload((s) => (s ? { ...s, pct } : s)),
        onFinalizing: () => setUpload((s) => (s ? { ...s, pct: 100, finalizing: true } : s)),
      });
      uploadedPath = path;
      await patchLesson(
        lessonId,
        kind === "video"
          ? { videoPath: path, durationSec: await readDuration(file).catch(() => null) }
          : { pdfPath: path },
      );
      minted = null; // it holds content now; never clean it up
      attachLesson(lessonId);
      onLibraryChanged();
    } catch (e) {
      // A cancel is the admin getting what they asked for, not a failure — but
      // a lesson minted for it is still an empty stub, so it still goes.
      if (!isUploadCancelled(e)) {
        setError(
          uploadedPath
            ? `The file uploaded, but could not be attached: ${
                e instanceof Error ? e.message : "unknown reason"
              }. Do not re-upload yet - the file already exists in storage.`
            : e instanceof Error
              ? e.message
              : "Upload failed (no error details available)",
        );
      }
      if (minted) await discardLesson(minted);
    } finally {
      setUpload(null);
    }
  }

  /** One guarded write against the backing lesson, minting it if needed. */
  async function withLesson(
    run: (lessonId: string) => Promise<void>,
    failureMessage: string,
  ) {
    setBusy(true);
    setError(null);
    let minted: string | null = null;
    try {
      const { lessonId, created } = await ensureLesson();
      if (created) minted = lessonId;
      await run(lessonId);
      minted = null;
      attachLesson(lessonId);
      onLibraryChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : failureMessage);
      if (minted) await discardLesson(minted);
    } finally {
      setBusy(false);
    }
  }

  async function addLink() {
    const label = linkLabel.trim();
    const url = linkUrl.trim();
    if (label.length === 0 || url.length === 0) return;
    if (!isSafeRoadmapMediaUrl(url)) {
      setError("Use a full http(s) link.");
      return;
    }
    await withLesson(async (lessonId) => {
      await patchLesson(lessonId, { resources: [...links, { label, url }] });
      setLinkLabel("");
      setLinkUrl("");
    }, "Could not add the link");
  }

  return (
    <div className="border-t border-[var(--hairline)] pt-3">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className={MICRO}>
          Material{attachedIds.length > 1 ? ` · ${attachedIds.length} videos, in order` : ""}
        </span>
        <button
          type="button"
          className={`${ICON_BTN} -my-2`}
          aria-label="Remove all material from this step"
          title="Remove every video from this step. They stay in Ripple's library."
          disabled={attachedIds.length === 0}
          onClick={() => onChangeIds([])}
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
      </div>

      {state === "failed" ? (
        <p className={HELP}>
          Ripple&apos;s library could not be loaded, so material cannot be changed right
          now. Anything already attached is untouched and creators still see it.
        </p>
      ) : state === "loading" ? (
        <p className={HELP}>Loading what this step is carrying…</p>
      ) : (
        <div className="space-y-3">
          <p className={HELP}>
            Upload a video, a PDF, links and notes straight onto this step. Creators watch
            them on How to use Ripple, in the order below, and the second one is locked
            until they finish the first. None of it changes when the step counts as done:
            that stays a live check on their account.
          </p>

          {/* ── THE ORDERED LIST. The whole point of the multi-select: the
              order is what a creator has to do, so it is edited here with the
              same up/down vocabulary the step list itself uses. Selecting a row
              points the editor below at that lesson. ── */}
          {attachedIds.length > 0 && (
            <ol data-testid={`creator-roadmap-${id}-lessons`} className="space-y-1">
              {attachedIds.map((lessonId, i) => {
                const opt = lessonById.get(lessonId);
                const isSelected = lessonId === selectedId;
                return (
                  <li
                    key={lessonId}
                    data-testid={`creator-roadmap-${id}-lesson-${i}`}
                    data-lesson-id={lessonId}
                    data-selected={isSelected ? "true" : undefined}
                    className={`flex items-center gap-2 border px-2 py-1.5 ${
                      isSelected
                        ? "border-[var(--color-primary)]"
                        : "border-[var(--hairline)]"
                    }`}
                  >
                    <span className={`${MICRO} shrink-0 nums`}>{i + 1}</span>
                    <button
                      type="button"
                      className="min-w-0 flex-1 truncate text-left text-body-sm text-themed hover:underline"
                      aria-label={`Edit ${opt?.title ?? lessonId}`}
                      onClick={() => setEditingId(lessonId)}
                      style={opt ? undefined : { color: "var(--color-danger)" }}
                    >
                      {opt?.summary ? `${opt.title} - ${opt.summary}` : `Missing material (${lessonId})`}
                    </button>
                    <div className="-my-2 flex shrink-0 flex-col">
                      <button
                        type="button"
                        className={`${ICON_BTN} min-h-[22px]`}
                        aria-label={`Move ${opt?.title ?? lessonId} up`}
                        disabled={i === 0}
                        onClick={() => {
                          const next = [...attachedIds];
                          [next[i - 1], next[i]] = [next[i], next[i - 1]];
                          onChangeIds(next);
                        }}
                      >
                        <ChevronUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        className={`${ICON_BTN} min-h-[22px]`}
                        aria-label={`Move ${opt?.title ?? lessonId} down`}
                        disabled={i === attachedIds.length - 1}
                        onClick={() => {
                          const next = [...attachedIds];
                          [next[i], next[i + 1]] = [next[i + 1], next[i]];
                          onChangeIds(next);
                        }}
                      >
                        <ChevronDown className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <button
                      type="button"
                      className={`${ICON_BTN} -my-2 shrink-0`}
                      aria-label={`Remove ${opt?.title ?? lessonId} from this step`}
                      onClick={() => onChangeIds(attachedIds.filter((x) => x !== lessonId))}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                );
              })}
            </ol>
          )}

          <p className={MICRO}>
            {attached
              ? `Editing: ${attached.title}`
              : attachedIds.length === 0
                ? "Nothing attached yet. Uploading below makes the first video."
                : "Editing the selected video"}
          </p>

          {dangling && (
            <p className="text-body-sm text-[var(--color-danger)]">
              The material attached to this step is no longer in Ripple&apos;s library, so
              creators see nothing for it. Upload something new, or remove it.
            </p>
          )}

          {error !== null && (
            <p
              role="alert"
              className="rounded-md border border-[var(--color-danger)] px-3 py-2 text-body-sm text-[var(--color-danger)]"
            >
              {error}
            </p>
          )}

          {/* Video and PDF are independent slots, exactly as they are in the
              course builder — same component, so progress and cancel behave
              identically on both screens. */}
          <div className="flex flex-wrap items-center gap-2">
            <div data-testid={`creator-roadmap-${id}-video-slot`}>
              <LessonAttachmentSlot
                kind="video"
                label="Video"
                noun="video"
                accept="video/*"
                filled={attached?.hasVideo === true}
                upload={videoUpload}
                onPick={(f) => void uploadFile(f, "video")}
                onRemove={() =>
                  void withLesson(
                    (lessonId) => patchLesson(lessonId, { videoPath: null, durationSec: null }),
                    "Could not remove the video",
                  )
                }
              />
            </div>
            <div data-testid={`creator-roadmap-${id}-pdf-slot`}>
              <LessonAttachmentSlot
                kind="pdf"
                label="PDF"
                noun="PDF"
                accept="application/pdf"
                filled={attached?.hasPdf === true}
                upload={pdfUpload}
                onPick={(f) => void uploadFile(f, "pdf")}
                onRemove={() =>
                  void withLesson(
                    (lessonId) => patchLesson(lessonId, { pdfPath: null }),
                    "Could not remove the PDF",
                  )
                }
              />
            </div>
          </div>

          {/* ── Links. PLURAL: `resources` is an array, and the owner said
              "links". This is also the ONLY way to attach a URL now — see the
              legacy row below for what happened to the MEDIA paste box. ── */}
          <div>
            <p className={`mb-1 ${MICRO}`}>Links</p>
            {links.length > 0 && (
              <ul className="mb-2 space-y-1">
                {links.map((l, i) => (
                  <li key={`${l.url}-${i}`} className="flex items-center gap-2">
                    <LinkIcon className="h-3.5 w-3.5 shrink-0 text-themed-muted" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate text-body-sm text-themed">
                      {l.label}
                      <span className="ml-2 text-themed-dim">{l.url}</span>
                    </span>
                    <button
                      type="button"
                      className={`${ICON_BTN} -my-2 shrink-0`}
                      aria-label={`Remove the link ${l.label}`}
                      disabled={busy}
                      onClick={() =>
                        void withLesson(
                          (lessonId) =>
                            patchLesson(lessonId, {
                              resources: links.filter((_, j) => j !== i),
                            }),
                          "Could not remove the link",
                        )
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {/* STACKED below `sm`. Three controls sharing one row at 390px
                shrank both inputs to about sixty pixels, which truncated even
                the PLACEHOLDERS ("What it", "http…") — caught in the 390px
                capture. `flex-wrap` did not save it: `flex-1` shrinks before
                it wraps. */}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <input
                data-testid={`creator-roadmap-${id}-link-label`}
                aria-label="Link title"
                placeholder="What it is"
                className={`${INPUT} min-w-0 sm:flex-1`}
                maxLength={120}
                value={linkLabel}
                onChange={(e) => setLinkLabel(e.target.value)}
              />
              <input
                data-testid={`creator-roadmap-${id}-link-url`}
                aria-label="Link address"
                placeholder="https://"
                className={`${INPUT} min-w-0 sm:flex-[2]`}
                maxLength={2048}
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
              />
              <button
                type="button"
                className={`${BTN_SECONDARY} shrink-0 justify-center`}
                disabled={busy || linkLabel.trim() === "" || linkUrl.trim() === ""}
                onClick={() => void addLink()}
              >
                Add link
              </button>
            </div>
          </div>

          {/* ⛔ THE RETIRED MEDIA PASTE BOX. A free-text "MEDIA" URL field sat
              here beside the picker. With real upload AND a links list, keeping
              it would leave THREE ways to put a URL on a step and no rule for
              which one a creator sees first, so the input is gone. The stored
              field is still parsed and still rendered to creators, so nothing
              already saved silently disappears — and it can be removed here,
              which is the one thing an admin would otherwise be unable to do to
              a value they can no longer see a control for. */}
          {legacyMediaUrl !== undefined && (
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-body-sm text-themed-muted">
                Older pasted link: {legacyMediaUrl}
              </span>
              <button
                type="button"
                className={`${ICON_BTN} -my-2 shrink-0`}
                aria-label="Remove the older pasted link"
                onClick={onClearLegacyMediaUrl}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* ── Notes ─────────────────────────────────────────────────────── */}
          <div>
            <p className={`mb-1 ${MICRO}`}>Notes</p>
            <textarea
              data-testid={`creator-roadmap-${id}-notes`}
              aria-label="Notes for this step"
              className="glass-input w-full px-3 py-2 text-body-sm"
              rows={3}
              maxLength={100000}
              placeholder="Anything a creator should read on this step…"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
            {notes !== (attached?.textContent ?? "") && (
              <button
                type="button"
                className={`${BTN_SECONDARY} mt-2`}
                disabled={busy}
                onClick={() =>
                  void withLesson(
                    (lessonId) =>
                      patchLesson(lessonId, { textContent: notes.trim() || null }),
                    "Could not save the notes",
                  )
                }
              >
                Save notes
              </button>
            )}
          </div>

          {/* ── Reusing material built elsewhere. DEMOTED, not deleted: it is
              still the only way to put ONE piece of material on two steps. ── */}
          <div>
            <button
              type="button"
              className={`${MICRO} inline-flex items-center gap-1 hover:text-themed`}
              onClick={() => setShowPicker((v) => !v)}
            >
              {showPicker ? (
                <ChevronUp className="h-3 w-3" />
              ) : (
                <ChevronDown className="h-3 w-3" />
              )}
              Add material from Ripple&apos;s library
            </button>
            {showPicker && (
              <div className="mt-2">
                {/* ⛳ AN "ADD" PICKER, NOT A "SET" PICKER (2026-09-05). It
                    APPENDS to the ordered list above and snaps back to its
                    placeholder, because a step carries a list now and a control
                    that showed one selected value would be lying about the
                    other. Removing and reordering live in the list itself. */}
                <SelectField
                  data-testid={`creator-roadmap-${id}-lessonId`}
                  aria-label="Add material to this step"
                  value=""
                  placeholder="Add a video…"
                  // Long course · module · title labels: the shared
                  // SelectContent cap (36rem or the trigger, whichever is
                  // wider) bounds the menu; each row truncates and keeps its
                  // full label in `title`.
                  onValueChange={(v) => {
                    if (v === "") return;
                    attachLesson(v);
                  }}
                  options={[
                    ...lessons
                      .filter((l) => l.isPlatformOrg)
                      .map((l) =>
                        lessonOption(l.id, l.title, [l.courseTitle, l.moduleTitle, l.summary].filter(Boolean).join(" · ")),
                      ),
                    // LISTED, NOT SELECTABLE. A lesson outside the platform org
                    // is refused by `resolveCreatorStepMedia`, so attaching one
                    // would put a video on the step that renders as nothing at
                    // all. Showing it disabled is how the admin learns the
                    // course has to be adopted first, instead of finding an
                    // empty step later.
                    ...(lessons.some((l) => !l.isPlatformOrg)
                      ? [
                          {
                            group: "Adopt the course first",
                            options: lessons
                              .filter((l) => !l.isPlatformOrg)
                              .map((l) => ({
                                ...lessonOption(l.id, l.title, [l.orgName, l.courseTitle, l.summary].filter(Boolean).join(" · ")),
                                disabled: true,
                              })),
                          },
                        ]
                      : []),
                  ]}
                />
                <p className={`mt-1 ${HELP}`}>
                  Adds material that already exists, so one video can serve several steps.
                  Removing it from a step never deletes it. Material in another org&apos;s
                  library is greyed out until that course is adopted at the top of this
                  page.
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** How long to wait for a video's metadata before giving up on its duration. */
const DURATION_PROBE_TIMEOUT_MS = 5_000;

/**
 * A video file's duration, read in the browser. Best-effort: a null duration
 * only costs the creator-side block its timestamp.
 *
 * ⚠️ IT MUST BE ABLE TO GIVE UP. This sits between "the bytes are in storage"
 * and "the path is attached to the lesson", so a promise that never settles
 * strands a finished upload unattached forever — no error, no progress, just a
 * step that stays empty. A container that fires neither `loadedmetadata` nor
 * `error` is not hypothetical: a codec the browser cannot demux does exactly
 * that, and so does any environment without a real media stack. Hence the cap.
 */
function readDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error("metadata timed out"))),
      DURATION_PROBE_TIMEOUT_MS,
    );
    let el: HTMLVideoElement;
    try {
      el = document.createElement("video");
      el.preload = "metadata";
      el.onloadedmetadata = () =>
        finish(() => {
          URL.revokeObjectURL(el.src);
          resolve(Math.round(el.duration));
        });
      el.onerror = () => finish(() => reject(new Error("metadata")));
      el.src = URL.createObjectURL(file);
    } catch (e) {
      finish(() => reject(e instanceof Error ? e : new Error("metadata")));
    }
  });
}

/**
 * One labelled field with its own reset. The reset button is DISABLED, not
 * hidden, when the field is untouched: a control that appears and disappears as
 * you type is harder to aim at than one that greys out.
 */
function FieldRow({
  label,
  id,
  field,
  value,
  codeDefault,
  overridden,
  maxLength,
  multiline,
  error,
  onChange,
  onReset,
}: {
  label: string;
  id: CreatorOnboardingStepId;
  field: StepTextField;
  value: string;
  codeDefault: string;
  overridden: boolean;
  maxLength: number;
  multiline?: boolean;
  error?: string | null;
  onChange: (
    id: CreatorOnboardingStepId,
    field: StepTextField,
    raw: string,
    codeDefault: string,
  ) => void;
  onReset: () => void;
}) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className={MICRO}>
          {label}
          {overridden && " · Edited"}
        </span>
        <button
          type="button"
          className={`${ICON_BTN} -my-2`}
          aria-label={`Reset ${label} to the code default`}
          title={`Reset to: ${codeDefault}`}
          disabled={!overridden}
          onClick={onReset}
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
      </div>
      {multiline ? (
        <textarea
          data-testid={`creator-roadmap-${id}-${field}`}
          className="glass-input w-full px-3 py-2 text-body-sm"
          rows={2}
          maxLength={maxLength}
          value={value}
          onChange={(e) => onChange(id, field, e.target.value, codeDefault)}
        />
      ) : (
        <input
          data-testid={`creator-roadmap-${id}-${field}`}
          className={INPUT}
          maxLength={maxLength}
          value={value}
          onChange={(e) => onChange(id, field, e.target.value, codeDefault)}
        />
      )}
      {error != null && (
        <p className="mt-1 text-body-sm text-[var(--color-danger)]">{error}</p>
      )}
    </div>
  );
}
