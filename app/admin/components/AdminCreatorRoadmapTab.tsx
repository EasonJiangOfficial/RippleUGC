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
 * V2.1 visual language, matched to the roadmap builder next door: radius 0,
 * hairline cards, mono micro-caps labels, typographic status (7px square dot),
 * no filled pills, no `animate-spin`.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Route as RouteIcon, RotateCcw } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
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
  parseCreatorRoadmapOverrides,
  isSafeRoadmapMediaUrl,
  type CreatorRoadmapOverrides,
  type CreatorRoadmapStepOverride,
} from "@/lib/creator/onboarding-roadmap-overrides";
import { adminPlatformScopeHeader } from "@/lib/community/admin-platform-scope";

// ─── V2.1 recipe constants, spelled the same way the roadmap builder spells
//     them (app/community/roadmap/page.tsx) so the two tabs read as siblings
//     rather than as two products. ────────────────────────────────────────────
const CARD = "border border-[var(--hairline)] bg-[var(--surface)]";
const INPUT = "glass-input h-9 w-full px-3 text-body-sm";
const MICRO = "font-mono text-micro uppercase text-themed-muted";
const HELP = "text-body-sm text-themed-muted";
const BTN_PRIMARY =
  "inline-flex h-9 items-center gap-1.5 border border-[var(--accent-fill-border)] bg-[var(--color-primary)] px-4 text-body-sm font-medium text-[var(--color-primary-foreground)] transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)] active:translate-y-px disabled:opacity-50";
const BTN_SECONDARY =
  "inline-flex h-9 items-center gap-1.5 border border-[var(--border-strong)] px-3 text-body-sm text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] active:translate-y-px disabled:opacity-50";
const ICON_BTN =
  "inline-flex min-h-[44px] min-w-[44px] items-center justify-center text-themed-muted transition-colors duration-state ease-state hover:text-themed disabled:opacity-30 disabled:hover:text-themed-muted";

interface LessonOpt {
  id: string;
  title: string;
  courseTitle: string;
  moduleTitle: string;
  /** "Video · PDF · 2 links" — what a creator would actually get. */
  summary: string;
  /** No video, PDF, text or attachments: nothing to show a creator. */
  isEmpty: boolean;
}

interface RawLesson {
  id: string;
  title: string;
  hasVideo?: boolean;
  hasPdf?: boolean;
  hasText?: boolean;
  isEmpty?: boolean;
  resources?: unknown;
  orgResources?: { kind?: string }[];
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

/** The 7px square dot + mono micro-caps label. V2.1 status, never a filled pill. */
function StatusDot({ tone, children }: { tone: string; children: React.ReactNode }) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5 font-mono text-micro uppercase"
      style={{ color: tone }}
    >
      <span aria-hidden="true" className="h-[7px] w-[7px]" style={{ backgroundColor: tone }} />
      {children}
    </span>
  );
}

type StepTextField = "title" | "description" | "href" | "mediaUrl";

/** Immutably set one field of one step's override, or DELETE it when cleared. */
function withStepField(
  overrides: CreatorRoadmapOverrides,
  id: CreatorOnboardingStepId,
  field: keyof CreatorRoadmapStepOverride,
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
  const [expanded, setExpanded] = useState<CreatorOnboardingStepId | null>(null);
  const [lessons, setLessons] = useState<LessonOpt[]>([]);
  const [lessonsState, setLessonsState] = useState<"loading" | "ok" | "failed">("loading");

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
        const res = await fetch("/api/community/courses", {
          headers: adminPlatformScopeHeader(),
        });
        if (!res.ok) throw new Error(`the library request failed (${res.status})`);
        const body = await res.json();
        if (!alive) return;
        const courses = (body?.courses ?? []) as {
          title?: string;
          modules?: { title?: string; lessons?: RawLesson[] }[];
        }[];
        const flat: LessonOpt[] = [];
        for (const c of courses) {
          for (const m of c.modules ?? []) {
            for (const l of m.lessons ?? []) {
              flat.push({
                id: l.id,
                title: l.title,
                courseTitle: c.title ?? "Course",
                moduleTitle: m.title ?? "Module",
                summary: lessonSummary(l),
                isEmpty: l.isEmpty === true,
              });
            }
          }
        }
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
  }, [reloadNonce]);

  const lessonById = useMemo(
    () => new Map(lessons.map((l) => [l.id, l])),
    [lessons],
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

      <ol className="space-y-2">
        {ordered.map((step, index) => {
          const override = draft.steps?.[step.id] ?? {};
          const toggleable = isCreatorRoadmapStepToggleable(step.id);
          const isOpen = expanded === step.id;
          const edited = Object.keys(override).length > 0;
          const hidden = override.hidden === true && toggleable;
          const optional = override.optional === true && toggleable;
          const hrefBad = override.href !== undefined && !isSafeRoadmapHref(override.href);
          const mediaBad =
            override.mediaUrl !== undefined && !isSafeRoadmapMediaUrl(override.mediaUrl);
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
                    <span className={`ml-2 ${MICRO}`}>{step.id}</span>
                    {edited && <span className={`ml-2 ${MICRO}`}>· Edited</span>}
                    {override.lessonId && (
                      <span
                        className={`ml-2 ${MICRO}`}
                        style={
                          lessonById.has(override.lessonId)
                            ? undefined
                            : { color: "var(--color-danger)" }
                        }
                      >
                        · {lessonById.get(override.lessonId)?.summary ?? "Material missing"}
                      </span>
                    )}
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
                    <FieldRow
                      label="Media"
                      id={step.id}
                      field="mediaUrl"
                      value={override.mediaUrl ?? ""}
                      codeDefault=""
                      overridden={override.mediaUrl !== undefined}
                      maxLength={512}
                      error={
                        mediaBad
                          ? "Use a full http(s) link to a video, file, or page"
                          : null
                      }
                      onChange={setField}
                      onReset={() =>
                        setDraft((d) => withStepField(d, step.id, "mediaUrl", undefined))
                      }
                    />

                    <MaterialRow
                      id={step.id}
                      lessons={lessons}
                      lessonById={lessonById}
                      state={lessonsState}
                      value={override.lessonId}
                      onChange={(lessonId) => {
                        setSavedNote(false);
                        setDraft((d) => withStepField(d, step.id, "lessonId", lessonId));
                      }}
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
                  <span className={MICRO}>{route.href}</span>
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

function MaterialRow({
  id,
  lessons,
  lessonById,
  state,
  value,
  onChange,
}: {
  id: CreatorOnboardingStepId;
  lessons: LessonOpt[];
  lessonById: Map<string, LessonOpt>;
  state: "loading" | "ok" | "failed";
  value: string | undefined;
  onChange: (lessonId: string | undefined) => void;
}) {
  const attached = value ? lessonById.get(value) : undefined;
  const dangling = !!value && !attached;

  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className={MICRO}>Material{value ? " · Attached" : ""}</span>
        <button
          type="button"
          className={`${ICON_BTN} -my-2`}
          aria-label="Remove the material from this step"
          title="Remove the material from this step"
          disabled={!value}
          onClick={() => onChange(undefined)}
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
      </div>

      {state === "failed" ? (
        <p className={HELP}>
          Ripple&apos;s lesson library could not be loaded, so material cannot be changed
          right now. Anything already attached is untouched and creators still see it.
        </p>
      ) : state === "loading" ? (
        <p className={HELP}>Loading Ripple&apos;s lesson library…</p>
      ) : (
        <>
          <select
            data-testid={`creator-roadmap-${id}-lessonId`}
            aria-label="Material for this step"
            className={INPUT}
            value={value ?? ""}
            onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)}
          >
            <option value="">No material</option>
            {dangling && <option value={value}>Missing lesson ({value})</option>}
            {lessons.map((l) => (
              <option key={l.id} value={l.id}>
                {l.courseTitle} · {l.moduleTitle} · {l.title} - {l.summary}
              </option>
            ))}
          </select>
          {dangling ? (
            <p className="mt-1 text-body-sm text-[var(--color-danger)]">
              This lesson is no longer in Ripple&apos;s library, so creators see nothing for
              it. Pick another one, or remove it.
            </p>
          ) : attached ? (
            <p className={`mt-1 ${HELP}`}>Creators see: {attached.summary}.</p>
          ) : lessons.length === 0 ? (
            <p className={`mt-1 ${HELP}`}>
              Ripple&apos;s library has no lesson with anything in it yet. Add one in the
              Editor Course tab - a lesson can hold a video, a PDF, notes, links and
              library files at once, and all of it lands on the step.
            </p>
          ) : (
            <p className={`mt-1 ${HELP}`}>
              Optional. Attach a lesson and creators get its video, files and links right
              on this step. It never changes when the step counts as done - that stays a
              live check on their account.
            </p>
          )}
        </>
      )}
    </div>
  );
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
