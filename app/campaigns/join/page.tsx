"use client";

/**
 * /campaigns/join?master=<masterId> — the guided "join an open campaign" flow.
 *
 * Owner request: joining an OPEN (admin-flagged joinable) campaign used to be a
 * one-click POST + toast. It now routes through a create-LIKE, PREFILLED,
 * EDITABLE wizard so the joiner SEES the campaign's defaults and can review /
 * edit before committing.
 *
 * COMMIT AT FINISH (Resolution B). Nothing is written at entry:
 *   1. ENTRY previews the master READ-ONLY (GET /api/campaigns/joinable/[master],
 *      ZERO DB writes) and seeds the wizard into CLIENT-HELD state. Every step's
 *      "save" merges into that local state + an edits accumulator — NO PATCH.
 *      Abandoning the wizard at any step leaves zero residue (nothing exists yet).
 *   2. FINISH commits EVERYTHING in one POST /api/campaigns/joinable/[master]/join
 *      — an interactive transaction that takes a per-creator advisory lock,
 *      re-validates the master + own-campaigns cap IN-TX, creates the replica
 *      (partial-unique claim → P2002 = idempotent "already joined"), and upserts
 *      the BrandMembership. On success we redirect to /campaigns/<newId>, where
 *      account-connect happens AFTER the commit.
 *
 * ADAPTIVE editability (isStepReadOnly), decided by the previewed master's
 * server-computed `brandSponsored` flag (isBrandSponsoredCampaign):
 *   - CASE A brand-SPONSORED (brandSponsored true): hashtags / daily limit / pay
 *     are brand-controlled → rendered READ-ONLY; only connect-accounts + review/
 *     notes are editable. The read-only steps write NO edit (belt); the
 *     finish-commit's brand strip is the server-side backstop (suspenders).
 *   - CASE B NOT sponsored (brandSponsored false): a standalone replica (brandId
 *     null) OR a COMMUNITY-org master (brandId set, orgType COMMUNITY) — every
 *     step editable; the joiner controls their own hashtags / daily limit / pay.
 *
 * It REUSES the create wizard's shell + the onboarding leaf steps; only Step 1
 * (the create seam that POSTs a new campaign) is replaced by the join seed.
 */

import { notifyCreditsChanged } from "@/components/credits/credits-changed";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Spinner } from "@/components/ui/Spinner";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { CreateWizardShell } from "@/components/campaigns/wizard/CreateWizardChrome";
import { StepPartnerCall } from "@/components/campaigns/wizard/StepPartnerCall";
import { StepFulfilment } from "@/components/campaigns/wizard/StepFulfilment";
import { JoinStepBasics } from "@/components/campaigns/wizard/JoinStepBasics";
import { JoinStepReview } from "@/components/campaigns/wizard/JoinStepReview";
import { JoinStepConnect } from "@/components/campaigns/wizard/JoinStepConnect";
import { StepHashtags } from "@/components/onboarding/StepHashtags";
import { StepDailyLimit } from "@/components/onboarding/StepDailyLimit";
import { StepPay } from "@/components/onboarding/StepPay";
import type { PayLaneKey } from "@/components/campaigns/PayStructureForm";
import {
  parseWizardCampaign,
  type WizardCampaign,
} from "@/components/onboarding/wizard-core";
import {
  TOTAL_CREATE_STEPS,
  CONNECT_ACCOUNTS_STEP,
  type BasicsDraft,
  type StepDraft,
  boostFailureMessage,
} from "@/components/campaigns/wizard/create-wizard-core";
import {
  JOIN_FIRST_STEP,
  resolveVisibleStep,
  isStepReadOnly,
  isBrandReplica,
  interpretPreviewResponse,
  interpretJoinResponse,
  PREVIEW_LOAD_TIMEOUT_MS,
} from "@/components/campaigns/wizard/join-wizard-core";
import {
  readWizardConnectState,
  persistWizardConnectState,
  clearWizardConnectState,
} from "@/components/campaigns/wizard/wizard-connect-persist";
import type { FulfilmentValue } from "@/components/campaigns/wizard/FulfilmentChoice";

/**
 * The pay lanes a BRAND-sponsored master owns, frozen on step 4 for CASE A
 * only (see the `lockedLanes` prop below). Module-level so the array identity
 * is stable across renders and the set is stated in exactly one place.
 */
const PAY_LANES_BRAND_OWNED: readonly PayLaneKey[] = [
  "counting",
  "retainer",
  "flatRate",
];

/** Platforms the inline connect step offers (mirrors the /accounts set). */
type WizardPlatform = "instagram" | "tiktok" | "youtube" | "facebook";
const WIZARD_PLATFORMS: readonly WizardPlatform[] = [
  "instagram",
  "tiktok",
  "youtube",
  "facebook",
];

/** Narrow a returned `?success=<slug>` value to a supported platform, or null. */
function normalizeReturnedPlatform(raw: string | null): WizardPlatform | null {
  if (!raw) return null;
  const key = raw.toLowerCase();
  return (WIZARD_PLATFORMS as readonly string[]).includes(key)
    ? (key as WizardPlatform)
    : null;
}

/**
 * Append the first bound-elsewhere outcome to the campaign-page redirect as the
 * shared be_* query params (the exact channel parseBoundElsewhereFromQuery reads
 * — lib/oauth-connect-helpers.ts). URLSearchParams percent-encodes every value,
 * so no raw markup can reach the URL.
 */
function withBoundElsewhereQuery(dest: string, be: unknown): string {
  const first = Array.isArray(be) ? (be[0] as Record<string, unknown>) : null;
  const platform = first?.platform;
  const campaignId = first?.campaignId;
  if (typeof platform !== "string" || typeof campaignId !== "string") return dest;
  const q = new URLSearchParams();
  q.set("be_platform", platform);
  q.set("be_campaignId", campaignId);
  if (typeof first?.campaignName === "string") {
    q.set("be_campaignName", first.campaignName);
  }
  q.set(
    "be_reason",
    first?.reason === "slot_occupied" ? "slot_occupied" : "bound_elsewhere",
  );
  return `${dest}?${q.toString()}`;
}

type Phase = "loading" | "capped" | "notCreator" | "error" | "ready";

export default function JoinCampaignWizardPage() {
  const router = useRouter();

  const [phase, setPhase] = useState<Phase>("loading");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [campaign, setCampaign] = useState<WizardCampaign | null>(null);
  // Whether the previewed master is brand-SPONSORED (steps 2-4 read-only). The
  // server decides it (isBrandSponsoredCampaign); the client can't read orgType.
  // Default TRUE = locked so a pre-preview / failed-load state fails closed.
  const [brandSponsored, setBrandSponsored] = useState(true);
  const [step, setStep] = useState(JOIN_FIRST_STEP);
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  // Normal-vs-boosted, chosen on the Review step. `null` until the joiner
  // picks — Finish is disabled until then (see JoinStepReview's primaryDisabled).
  const [fulfilment, setFulfilment] = useState<FulfilmentValue | null>(null);
  // A finish-time boost-charge failure on the campaign the join just created.
  // The join itself already committed by the time this can fire — it never
  // blocks reaching the new campaign, only reports the boost didn't take.
  const [boostError, setBoostError] = useState<string | null>(null);
  // A platform the creator just connected via a SAME-TAB OAuth round-trip
  // (/campaigns/join?...&success=<platform>) — passed once to the connect step
  // on restore so it reconciles + records it. Null in the steady state.
  const [justConnectedPlatform, setJustConnectedPlatform] =
    useState<WizardPlatform | null>(null);
  // A one-shot connect-FAILURE code returned via a SAME-TAB OAuth round-trip
  // (/campaigns/join?...&error=<code>) — passed once to the connect step so a
  // mobile / popup-blocked creator sees the failure inline and can retry
  // without being ejected from the wizard (P2-2). Null in the steady state.
  const [connectError, setConnectError] = useState<string | null>(null);
  // The platform + detail slug the Post-For-Me callback ALSO appends to the
  // same-tab failure return (?...&platform=<slug>&detail=<slug> —
  // app/api/oauth/post-for-me/callback/route.ts) alongside `error`. Threaded
  // to JoinStepConnect so a same-tab (mobile / popup-blocked) failure gets the
  // SAME platform-aware copy (e.g. the Facebook missing-Page explanation) the
  // desktop-popup path already renders, instead of the generic fallback. Null
  // in the steady state.
  const [connectErrorPlatform, setConnectErrorPlatform] = useState<
    string | null
  >(null);
  const [connectErrorDetail, setConnectErrorDetail] = useState<string | null>(
    null,
  );
  // A one-shot connect-NOTICE code returned via a SAME-TAB OAuth round-trip
  // (/campaigns/join?...&notice=<code>) — a plan-downgrade the creator must see
  // even though the connect succeeded. Passed once to the connect step, which
  // renders it as a non-blocking banner (D2). Null in the steady state.
  const [connectNotice, setConnectNotice] = useState<string | null>(null);

  // The joiner's edited config, accumulated across steps and sent as the ONE
  // finish-commit body. A ref (not state) because the leaf steps read `campaign`
  // for prefill, not this — and the finish handler must read the LATEST edits
  // synchronously (a notes edit merges here immediately before onFinish fires,
  // with no async state-flush race).
  const editsRef = useRef<Record<string, unknown>>({});
  // Step 6's Facebook cross-post switch (boosted only). ON by default. The
  // value rides in editsRef, so it is sent in the Finish body and survives a
  // reload with the other edits; this state only drives the switch.
  const [facebookCrosspost, setFacebookCrosspost] = useState<boolean>(
    () => (editsRef.current.boostedFacebookCrosspost as boolean | undefined) ?? true,
  );
  // The master id (= the preview's id) is the commit target for the finish POST
  // AND the sessionStorage persistence key across the OAuth round-trip.
  const masterIdRef = useRef<string | null>(null);
  // The just-joined campaign's destination URL, set only once the join commit
  // has succeeded and a subsequent BOOST attempt failed. Lets "Finish without
  // boosting" navigate to the campaign that already exists without re-running
  // the join commit. Null in the steady state.
  const committedCampaignDestRef = useRef<string | null>(null);
  const [committedCampaignId, setCommittedCampaignId] = useState<string | undefined>();
  // Platforms the joiner has connected inline so far — the FALLBACK finish-time
  // auto-attach hint. Lowercase; a ref so a connect completion updates it
  // synchronously before the finish body is built.
  const connectedPlatformsRef = useRef<Set<string>>(new Set());
  // ConnectedAccount ids the joiner EXPLICITLY ticked on step 5 — the PRIMARY
  // finish-time attach instruction. A ref for the same reason: the tick handler
  // must be visible to the finish body without an async state flush.
  const selectedAccountIdsRef = useRef<readonly string[]>([]);
  // Mirror of `step` for persistence reads outside the render cycle.
  const stepRef = useRef(step);
  useEffect(() => {
    stepRef.current = step;
  }, [step]);
  // Mirror of `fulfilment` (the Step-1 choice) for the same reason — without
  // carrying it into the persisted snapshot, a same-tab OAuth round-trip or a
  // plain refresh mid-wizard would restore PAST step 1 (the only place it's
  // set) and strand the joiner at Review with Finish permanently disabled.
  const fulfilmentRef = useRef(fulfilment);
  useEffect(() => {
    fulfilmentRef.current = fulfilment;
  }, [fulfilment]);
  // The Step-2 name/color draft (JoinStepBasics, CASE B only). Continuous —
  // NOT a one-shot resume seed — so it survives both a refresh AND an
  // in-session Back/Forward: JoinStepBasics has no partial-save mechanism at
  // all before Continue (unlike hashtags/daily-limit, which PATCH the real
  // campaign), so this is the only thing keeping a typed rename alive across
  // either kind of round trip. Mirrored into a ref for persistState's
  // synchronous reads, same pattern as fulfilmentRef.
  const [basicsDraft, setBasicsDraft] = useState<BasicsDraft | undefined>(undefined);
  const basicsDraftRef = useRef(basicsDraft);
  useEffect(() => {
    basicsDraftRef.current = basicsDraft;
  }, [basicsDraft]);
  // The Review step's personal-notes draft — same continuous reasoning as
  // basicsDraft: notes are never PATCHed mid-wizard, only merged into `edits`
  // at Finish, so nothing else keeps a typed-but-unfinished note alive.
  const [notesDraft, setNotesDraft] = useState<string | undefined>(undefined);
  const notesDraftRef = useRef(notesDraft);
  useEffect(() => {
    notesDraftRef.current = notesDraft;
  }, [notesDraft]);
  // Live, not-yet-saved edits on whichever of hashtags/daily-limit is
  // CURRENTLY showing — a refresh-only safety net (create-wizard-core.ts's
  // StepDraft doc), cleared on every step transition. Unlike basicsDraft/
  // notesDraft this does NOT need in-session Back/Forward survival: once
  // Continue is clicked the value is durable via the real campaign/editsRef,
  // so a plain ref (write-only outside render) is enough.
  const stepDraftRef = useRef<StepDraft>({});
  // One-shot seed for the leaf that's about to mount right after a resume.
  const [resumedStepDraft, setResumedStepDraft] = useState<StepDraft>({});
  // Guard against a double preview fetch (React strict-mode dev double-invoke).
  const startedRef = useRef(false);
  // Bumped on every loadPreview() call and on unmount; a response whose
  // generation no longer matches is stale (superseded by a Retry, or the
  // page unmounted) and must not touch state.
  const loadGenerationRef = useRef(0);
  // The in-flight preview fetch's controller, so Retry (or unmount) can abort
  // a still-pending request instead of leaving it to resolve into the void.
  const previewControllerRef = useRef<AbortController | null>(null);

  /**
   * Persist the wizard's resumable state (step + edits + connected platforms)
   * to sessionStorage keyed by the master id, so a same-tab OAuth round-trip
   * (mobile / popup-blocked) restores it. Client-only — no DB write, so an
   * abandoned wizard still commits nothing.
   */
  const persistState = useCallback(
    (stepOverride?: number, fulfilmentOverride?: FulfilmentValue | null) => {
      const masterId = masterIdRef.current;
      if (!masterId) return;
      const fulfilmentValue = fulfilmentOverride ?? fulfilmentRef.current;
      persistWizardConnectState(masterId, {
        step: stepOverride ?? stepRef.current,
        edits: editsRef.current,
        connectedPlatforms: Array.from(connectedPlatformsRef.current),
        selectedAccountIds: selectedAccountIdsRef.current,
        ...(fulfilmentValue ? { fulfilment: fulfilmentValue } : {}),
        ...(basicsDraftRef.current ? { basicsDraft: basicsDraftRef.current } : {}),
        ...(Object.keys(stepDraftRef.current).length > 0
          ? { stepDraft: stepDraftRef.current }
          : {}),
        ...(notesDraftRef.current !== undefined
          ? { notesDraft: notesDraftRef.current }
          : {}),
      });
    },
    [],
  );

  /**
   * Load (or re-load, on Retry) the entry preview. ZERO writes. Bounded by
   * PREVIEW_LOAD_TIMEOUT_MS via AbortController so a hung request (never
   * resolves, never rejects) cannot leave `phase` stuck at "loading" forever
   * — see PREVIEW_LOAD_TIMEOUT_MS's doc comment for the incident this fixes.
   * The ENTIRE body (including the "ready" seeding below) runs inside the
   * try so an unexpected throw anywhere in this path lands on the error
   * card, never on an un-terminated spinner.
   */
  const loadPreview = useCallback(() => {
    loadGenerationRef.current += 1;
    const myGeneration = loadGenerationRef.current;
    previewControllerRef.current?.abort();
    const controller = new AbortController();
    previewControllerRef.current = controller;
    const timeoutId = setTimeout(
      () => controller.abort(),
      PREVIEW_LOAD_TIMEOUT_MS,
    );
    const stale = () => loadGenerationRef.current !== myGeneration;

    void (async () => {
      try {
        const search = new URLSearchParams(window.location.search);
        const masterId = search.get("master");
        if (!masterId) {
          if (!stale()) {
            setErrorMessage("No UGC deal was specified to join.");
            setPhase("error");
          }
          return;
        }
        masterIdRef.current = masterId;

        // ENTRY = read-only preview (ZERO writes). Seed the wizard from it.
        let outcome;
        try {
          const res = await fetch(
            `/api/campaigns/joinable/${encodeURIComponent(masterId)}`,
            { signal: controller.signal },
          );
          const body: unknown = await res.json().catch(() => null);
          outcome = interpretPreviewResponse(res.ok, res.status, body);
        } catch (err) {
          outcome = {
            kind: "error" as const,
            message:
              err instanceof DOMException && err.name === "AbortError"
                ? "Timed out waiting for the UGC deal to load. Check your connection and retry."
                : "Couldn't reach the server. Check your connection and retry.",
          };
        }
        if (stale()) return;

        if (outcome.kind === "notCreator") {
          setErrorMessage(outcome.message);
          setPhase("notCreator");
          return;
        }
        if (outcome.kind === "error") {
          setErrorMessage(outcome.message);
          setPhase("error");
          return;
        }

        // ready — seed client-held state from the previewed master config, THEN
        // restore any persisted wizard state (an OAuth round-trip resumes here).
        const saved = readWizardConnectState(masterId);
        const justConnected = normalizeReturnedPlatform(search.get("success"));
        // A same-tab connect FAILURE returns with ?error=<code> (no ?success) —
        // surface it on the connect step so the creator can retry (P2-2). The
        // callback also appends ?platform=<slug> (post_for_me_failed only) and
        // ?detail=<slug> — carry both so JoinStepConnect can render the SAME
        // platform-aware copy the desktop-popup path gets, instead of always
        // falling back to the generic message on this same-tab path.
        const errorParam = search.get("error");
        const errorPlatformParam = search.get("platform");
        const errorDetailParam = search.get("detail");
        // A same-tab SUCCESS may also carry ?notice=<code> (a plan downgrade such
        // as trial_recycled) — thread it to the connect step so the wizard shows
        // the downgrade instead of silently dropping it (D2).
        const noticeParam = search.get("notice");

        const restoredEdits = saved?.edits ?? {};
        editsRef.current = { ...restoredEdits };
        const connected = new Set<string>(
          (saved?.connectedPlatforms ?? []).map((p) => p.toLowerCase()),
        );
        if (justConnected) connected.add(justConnected);
        connectedPlatformsRef.current = connected;
        // The accounts the joiner had ticked before the OAuth round-trip unloaded
        // the page. Restored verbatim; JoinStepConnect prunes any that are no
        // longer claimable on its first refresh.
        selectedAccountIdsRef.current = saved?.selectedAccountIds ?? [];

        // Re-apply the joiner's edits over the freshly-previewed master so later
        // steps prefill from the edited values (the preview is re-fetched every
        // mount; the edits are the client-held layer on top).
        const seededCampaign =
          Object.keys(restoredEdits).length > 0
            ? parseWizardCampaign({ ...outcome.campaign, ...restoredEdits }) ??
              outcome.campaign
            : outcome.campaign;

        // A same-tab connect return (success OR failure) lands on the connect
        // step; otherwise restore the saved step (or the fulfilment step, 1,
        // on a fresh entry — always visible/first for BOTH cases).
        const targetStep =
          justConnected || errorParam
            ? CONNECT_ACCOUNTS_STEP
            : (saved?.step ?? JOIN_FIRST_STEP);

        const resolvedStep = resolveVisibleStep(targetStep, outcome.brandSponsored, 1);
        setCampaign(seededCampaign);
        setBrandSponsored(outcome.brandSponsored);
        setStep(resolvedStep);
        // Restore the Step-1 choice too — without this, a restore landing
        // past step 1 (the only place it's set) would show Finish
        // permanently disabled with no picker in sight to fix it.
        // ⚠️ NO LONGER COERCED TO NORMAL (owner 2026-08-26: *"you should be
        // able to choose normal vs boosted how else would it become
        // boosted"*). A joined UGC Deal is boostable, so a saved BOOSTED
        // choice is restored as-is.
        setFulfilment((saved?.fulfilment as FulfilmentValue | undefined) ?? "NORMAL");
        setBasicsDraft(saved?.basicsDraft);
        setNotesDraft(saved?.notesDraft);
        setFacebookCrosspost(restoredEdits.boostedFacebookCrosspost !== false);
        // The live current-step draft only matters if we land back on the
        // EXACT step that captured it — a same-tab OAuth/error return forces
        // the connect step regardless of where the draft was captured, in
        // which case applying it here would be stale.
        if (saved?.stepDraft && resolvedStep === (saved?.step ?? JOIN_FIRST_STEP)) {
          setResumedStepDraft(saved.stepDraft);
        }
        setJustConnectedPlatform(justConnected);
        setConnectError(errorParam);
        setConnectErrorPlatform(errorPlatformParam);
        setConnectErrorDetail(errorDetailParam);
        setConnectNotice(noticeParam);
        setPhase("ready");

        // Scrub the one-shot ?success / ?error / ?platform / ?detail / ?notice
        // params so a manual refresh doesn't re-run the post-connect reconcile,
        // re-show the failure, or re-show the notice (master stays so the
        // wizard still resolves).
        if (
          search.get("success") ||
          search.get("error") ||
          search.get("platform") ||
          search.get("detail") ||
          search.get("notice")
        ) {
          const url = new URL(window.location.href);
          url.searchParams.delete("success");
          url.searchParams.delete("error");
          url.searchParams.delete("platform");
          url.searchParams.delete("detail");
          url.searchParams.delete("notice");
          window.history.replaceState({}, "", url.pathname + url.search);
        }
      } catch {
        // Belt-and-suspenders: ANY uncaught throw in the block above (a bug
        // in a "pure" helper, a browser API misbehaving) must still resolve
        // to the error card, never leave `phase` on "loading" forever.
        if (!stale()) {
          setErrorMessage(
            "Couldn't load this UGC deal. Refresh and try again.",
          );
          setPhase("error");
        }
      } finally {
        clearTimeout(timeoutId);
      }
    })();
  }, []);

  // Re-run the preview load from the error card. Resets to the determinate
  // wait state first (mirrors AccessCheckFailedCard's onRetry contract).
  const retryLoadPreview = useCallback(() => {
    setErrorMessage("");
    setPhase("loading");
    loadPreview();
  }, [loadPreview]);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    // NO unmount-cancel/abort here, deliberately. `startedRef` already makes
    // this preview run exactly once, so React's dev double-invoke (mount ->
    // cleanup -> mount) never starts a second attempt. A cleanup that bumped
    // `loadGenerationRef` (or aborted the controller) would therefore silence
    // the ONLY attempt: the in-flight response would see `stale()` and set no
    // phase at all, leaving the page on the loader forever with no terminal
    // state. Settling state after unmount is a no-op in React 19; a page that
    // never leaves `loading` is not. The generation counter still guards the
    // RETRY path, which is where a second concurrent load can actually happen.
    loadPreview();
  }, [loadPreview]);

  const goToStep = useCallback(
    (next: number) => {
      setStep((current) => {
        // Walk over the ONE case-dependent skip (CASE A's brand-owned name &
        // color) in whichever direction this jump is heading, so a Next past
        // it or a Back into it both land on the nearest VISIBLE step instead
        // of a screen this campaign never shows. `brandSponsored` defaults
        // locked pre-preview, so this is safe even before the master resolves.
        const direction = next >= current ? 1 : -1;
        const resolved = resolveVisibleStep(next, brandSponsored, direction);
        // Leaving the step that owned any live current-step draft — the
        // value is durable via campaign/editsRef by now, or was never saved;
        // either way it must not survive onto a different step.
        stepDraftRef.current = {};
        setResumedStepDraft({});
        // Persist the new step so an OAuth round-trip from the connect step
        // resumes exactly here.
        persistState(resolved);
        return resolved;
      });
    },
    [brandSponsored, persistState],
  );

  // Each editable step "saves" into CLIENT-HELD state only — no network. It
  // merges the edit into the accumulator (sent at finish) and re-parses the
  // display campaign so later steps prefill from the edited values. Always
  // succeeds (returns null), matching the leaf steps' onSave contract.
  const saveCampaign = useCallback(
    async (data: Readonly<Record<string, unknown>>): Promise<string | null> => {
      editsRef.current = { ...editsRef.current, ...data };
      setCampaign((prev) => {
        if (!prev) return prev;
        return parseWizardCampaign({ ...prev, ...data }) ?? prev;
      });
      // Persist the accumulated edits so they survive an OAuth round-trip.
      persistState();
      return null;
    },
    [persistState],
  );

  // Live edits on whichever of hashtags/daily-limit is CURRENTLY showing —
  // reported on every keystroke so a refresh doesn't lose a value typed but
  // not yet Continued past. Pay's live draft isn't wired for the same reason
  // as the create wizard's (no single onChange surface, shared with Finances).
  const persistStepDraft = useCallback(
    (patch: StepDraft) => {
      stepDraftRef.current = patch;
      persistState();
    },
    [persistState],
  );

  // The connect step reports each platform the creator connects — record it
  // (drives the finish-time auto-attach) and persist immediately.
  const handlePlatformConnected = useCallback(
    (platform: WizardPlatform) => {
      const next = new Set(connectedPlatformsRef.current);
      next.add(platform.toLowerCase());
      connectedPlatformsRef.current = next;
      persistState();
    },
    [persistState],
  );

  // The connect step reports which of the creator's OWN accounts they ticked
  // for this campaign — the primary finish-time attach instruction. Recorded +
  // persisted immediately so an OAuth round-trip does not discard the choice.
  const handleSelectedAccountIdsChange = useCallback(
    (ids: readonly string[]) => {
      selectedAccountIdsRef.current = ids;
      persistState();
    },
    [persistState],
  );

  const handleFinish = useCallback((maxChargeCredits?: number) => {
    if (finishing || !campaign || !fulfilment) return;
    const masterId = masterIdRef.current;
    if (!masterId) return;
    setFinishing(true);
    setFinishError(null);
    setBoostError(null);

    void (async () => {
      let outcome;
      let body: unknown = null;
      try {
        const res = await fetch(
          `/api/campaigns/joinable/${encodeURIComponent(masterId)}/join`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // The edits accumulator PLUS the finish-time attach instruction:
            // the accounts the joiner explicitly PICKED (authoritative — the
            // server re-fetches each id under a userId fence), and the
            // platforms connected inline as the fallback for any platform no
            // pick covered.
            body: JSON.stringify({
              ...editsRef.current,
              // Step 6 shows Facebook ON unless the joiner turned it off, and a
              // re-link writes only a value it is sent: always send what the
              // switch shows, so an untouched ON is never silently left OFF.
              // NORMAL never shows the switch, so it sends nothing new.
              ...(fulfilmentRef.current === "BOOSTED"
                ? { boostedFacebookCrosspost: editsRef.current.boostedFacebookCrosspost !== false }
                : {}),
              connectedPlatforms: Array.from(connectedPlatformsRef.current),
              connectedAccountIds: selectedAccountIdsRef.current,
            }),
          },
        );
        body = await res.json().catch(() => null);
        outcome = interpretJoinResponse(res.ok, res.status, body);
      } catch {
        outcome = {
          kind: "error" as const,
          message: "Couldn't reach the server. Check your connection and retry.",
        };
      }

      if (outcome.kind === "ready") {
        // Committed — the persisted wizard state is spent; clear it so a later
        // visit to this master starts fresh.
        clearWizardConnectState(masterId);
        const dest = withBoundElsewhereQuery(
          `/campaigns/${outcome.campaignId}`,
          (body as { boundElsewhere?: unknown } | null)?.boundElsewhere,
        );
        committedCampaignDestRef.current = dest;
        setCommittedCampaignId(outcome.campaignId);

        // ⛳ BOOST THE JOINED DEAL, IF THAT IS WHAT THEY PICKED.
        //
        // This used to read "Never call /boost here" because boostCampaign
        // refused JOINED_REPLICA. Owner 2026-08-26 overruled that: a joined
        // UGC Deal is boostable and COUNTS against the plan entitlement like
        // any other (BOOSTED_CAMPAIGN_WHERE no longer excludes replicas).
        //
        // Charge only after the join commits; a failed boost stays retryable.
        if (fulfilmentRef.current === "BOOSTED") {
          try {
            const boostRes = await fetch(
              `/api/campaigns/${outcome.campaignId}/boost`,
              { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ maxChargeCredits }) },
            );
            if (!boostRes.ok) {
              const boostBody = await boostRes.json().catch(() => null);
              // ⛳ EVERY REFUSAL IS A REAL FAILURE AGAIN (2026-08-31) — same
              // rule as the create wizard. The pending-boost escape is gone
              // because the refusal it caught is gone.
              setBoostError(boostFailureMessage(boostBody));
              setFinishing(false);
              return;
            }
          } catch {
            setBoostError(
              "Couldn't reach the server to boost this UGC Deal. Check your connection and try again.",
            );
            setFinishing(false);
            return;
          }
        }

        if (fulfilmentRef.current === "BOOSTED") notifyCreditsChanged();
        router.push(dest);
        return;
      }
      if (outcome.kind === "capped") {
        setPhase("capped");
        return;
      }
      if (outcome.kind === "notCreator") {
        setErrorMessage(outcome.message);
        setPhase("notCreator");
        return;
      }
      // A transient/finish error (master gone, network) — keep the wizard open
      // and surface it inline so the joiner can retry without losing edits.
      setFinishError(outcome.message);
      setFinishing(false);
    })();
  }, [finishing, campaign, fulfilment, router]);

  // "Finish without boosting" from the boost-failure state: the join already
  // committed as NORMAL, so just navigate to it. Boosting stays reachable from
  // the UGC Deal page.
  const handleSkipBoostAndFinish = useCallback(() => {
    const dest = committedCampaignDestRef.current;
    if (!dest) return;
    setBoostError(null);
    router.push(dest);
  }, [router]);

  const requestExit = useCallback(() => {
    // Nothing was committed at entry — leaving simply returns to the campaigns
    // list, with zero residue (no replica exists until FINISH). Clear the
    // client-only persisted wizard state too so an intentional exit doesn't
    // silently re-restore on the next visit.
    const masterId = masterIdRef.current;
    if (masterId) clearWizardConnectState(masterId);
    router.push("/campaigns");
  }, [router]);

  if (phase === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--background)]">
        <div className="text-center">
          <Spinner size="lg" />
          <p className="mt-4 text-themed-muted text-sm animate-pulse">
            Loading the UGC deal…
          </p>
        </div>
      </div>
    );
  }

  if (phase === "capped") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--background)] px-4">
        <GlassCard className="w-full max-w-md p-8 text-center space-y-4">
          <h1 className="text-xl font-bold text-themed">UGC Deal limit reached</h1>
          <p className="text-sm text-themed-muted">
            You&apos;ve used every UGC deal your current plan allows. Upgrade to
            join more, or archive a UGC deal you no longer need.
          </p>
          <div className="flex gap-3 pt-2">
            <Button
              variant="ghost"
              className="flex-1"
              onClick={() => router.push("/campaigns")}
            >
              Back to UGC deals
            </Button>
            <Button
              variant="primary"
              className="flex-1"
              onClick={() => router.push("/pricing")}
            >
              Upgrade plan
            </Button>
          </div>
        </GlassCard>
      </div>
    );
  }

  if (phase === "notCreator" || phase === "error") {
    const isNotCreator = phase === "notCreator";
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--background)] px-4">
        <GlassCard className="w-full max-w-md p-8 text-center space-y-4">
          <h1 className="text-xl font-bold text-themed">
            {isNotCreator ? "Creator account required" : "Couldn't join"}
          </h1>
          <p className="text-sm text-themed-muted">
            {errorMessage ||
              "Something went wrong joining this UGC deal. Please try again."}
          </p>
          <div className="flex gap-3 pt-2">
            <Button
              variant={isNotCreator ? "primary" : "ghost"}
              className="flex-1"
              onClick={() => router.push("/campaigns")}
            >
              Back to UGC deals
            </Button>
            {/* A load failure is often transient (offline, a slow API). Give it
                a retry so the terminal state is recoverable instead of a dead
                end. A 403 "creator account required" is not retryable, so that
                phase keeps the single back button. */}
            {!isNotCreator && (
              <Button
                variant="primary"
                className="flex-1"
                // `retryLoadPreview`, NOT `window.location.reload()`. The
                // reload variant threw away the whole client (and any
                // ?success/?error round-trip params it had not scrubbed yet)
                // to re-run one GET, and left `retryLoadPreview` dead in this
                // file. Re-running the preview in place is the recoverable
                // terminal state this card exists for.
                onClick={retryLoadPreview}
              >
                Try again
              </Button>
            )}
          </div>
        </GlassCard>
      </div>
    );
  }

  // phase === "ready"
  if (!campaign) return null;
  const brandControlled = isBrandReplica(brandSponsored);

  return (
    <CreateWizardShell
      step={step}
      onExit={requestExit}
      onStepClick={finishing ? undefined : goToStep}
      // ⛳ So the progress rail reads "Book your partner call" instead of
      // "Connect accounts" on a boosted join. Same rule the create wizard
      // uses (createWizardStepLabel), not a second copy of it.
      fulfilment={fulfilment}
    >
      {step === 1 && (
        <StepFulfilment
          value={fulfilment}
          onChange={(next) => {
            setFulfilment(next);
            // Persist immediately (not just on nav) so a refresh right after
            // choosing, before any further click, doesn't lose it. Pass the
            // value explicitly — `fulfilmentRef` hasn't caught up to this
            // same-tick state update yet.
            persistState(undefined, next);
          }}
          onNext={() => goToStep(2)}
        />
      )}
      {step === 2 && !brandControlled && (
        <JoinStepBasics
          campaign={campaign}
          onSave={saveCampaign}
          onNext={() => goToStep(3)}
          onBack={() => goToStep(1)}
          draftName={basicsDraft?.name}
          draftColor={basicsDraft?.color}
          onDraftChange={(name, color) => {
            const next = { name, color };
            setBasicsDraft(next);
            basicsDraftRef.current = next;
            persistState();
          }}
        />
      )}
      {step === 3 && (
        <StepHashtags
          campaign={campaign}
          onSave={saveCampaign}
          onNext={() => goToStep(4)}
          onBack={() => goToStep(2)}
          readOnly={isStepReadOnly(brandSponsored, 3)}
          stepNumber={3}
          draftValue={resumedStepDraft.defaultHashtags}
          onDraftChange={(value) => persistStepDraft({ defaultHashtags: value })}
        />
      )}
      {step === 4 && (
        <StepDailyLimit
          campaign={campaign}
          onSave={saveCampaign}
          onNext={() => goToStep(5)}
          onBack={() => goToStep(3)}
          readOnly={isStepReadOnly(brandSponsored, 4)}
          stepNumber={4}
          draftValue={resumedStepDraft.dailyVideos}
          onDraftChange={(value) => persistStepDraft({ dailyVideos: value })}
        />
      )}
      {step === 5 && (
        <StepPay
          campaign={campaign}
          onSave={saveCampaign}
          onNext={() => goToStep(6)}
          onBack={() => goToStep(4)}
          readOnly={isStepReadOnly(brandSponsored, 5)}
          stepNumber={5}
          // WHO ACTUALLY OWNS THESE THREE LANES (owner report 2026-08: "there
          // are two options that are locked and only set by campaign, which
          // doesn't even make sense because these are open campaigns. There are
          // no brands controlling them").
          //
          // This used to be an UNCONDITIONAL freeze, and the reason was a
          // SCHEMA limitation, not a business rule: the finish-commit schema
          // (finishSchema / JoinEdits) did not declare viewAggregationMode /
          // viewFreezeDays / retainerEnabled / retainerAmount / flatRateEnabled
          // / flatRateAmount, so an editable control would have taken money
          // input and dropped it in zod's unknown-key strip. Presenting that to
          // a joiner as "Set by the campaign" — on a community campaign with no
          // brand anywhere near it — was the bug. The commit now ACCEPTS all
          // six, so the lock is scoped to the case where it is TRUE.
          //
          // CASE A brand-SPONSORED: the brand committed to these numbers, so
          // they stay frozen. The whole step is already `readOnly` here; this
          // prop is the belt to that suspenders, and it is what keeps the FLAT
          // RATE safe — a ONE-TIME payment a joiner who could raise it would be
          // resizing when it can only ever be made once. buildReplicaData's
          // brand strip is the server-side backstop either way.
          //
          // CASE B NOT sponsored: the replica is the creator's OWN campaign.
          // PATCH /api/campaigns/[id] already lets them edit every one of these
          // the second the join finishes, so freezing them for the length of
          // one wizard bought nothing and lied about why.
          lockedLanes={
            isBrandReplica(brandSponsored)
              ? PAY_LANES_BRAND_OWNED
              : undefined
          }
        />
      )}
      {/* ⛳ BOOSTED DOES NOT OAUTH (owner 2026-08-26: *"if I choose boosted
          campagin it shoudlnt show this it shoudl show booking a call"*). On
          the partner rail the PARTNER attaches the accounts on the call, so
          showing a creator OAuth buttons here contradicts the model and the
          admin-controlled-connect refusal they would hit anyway.

          ⚠️ `campaign={null}`, deliberately. The join wizard commits NOTHING
          until Finish, so there is no replica id at this point and
          `campaign` here is the MASTER preview, not the joiner's deal.
          StepPartnerCall runs campaign-less: booking link from the
          creator-wide endpoint, Continue never blocked. The boost itself is
          attempted at Finish, against the id the join returns. */}
      {step === 6 && fulfilment === "BOOSTED" && (
        <StepPartnerCall
          campaign={null}
          facebookCrosspost={facebookCrosspost}
          onFacebookCrosspostChange={(next) => {
            editsRef.current = { ...editsRef.current, boostedFacebookCrosspost: next };
            setFacebookCrosspost(next);
            persistState();
          }}
          onNext={() => goToStep(7)}
          onBack={() => goToStep(5)}
          stepNumber={6}
        />
      )}
      {step === 6 && fulfilment !== "BOOSTED" && masterIdRef.current && (
        <JoinStepConnect
          masterId={masterIdRef.current}
          justConnectedPlatform={justConnectedPlatform}
          initialError={connectError}
          initialErrorPlatform={connectErrorPlatform}
          initialErrorDetail={connectErrorDetail}
          initialNotice={connectNotice}
          onPersistBeforeRedirect={() => persistState(CONNECT_ACCOUNTS_STEP)}
          onPlatformConnected={handlePlatformConnected}
          initialSelectedAccountIds={selectedAccountIdsRef.current}
          onSelectedAccountIdsChange={handleSelectedAccountIdsChange}
          onNext={() => goToStep(7)}
          onBack={() => goToStep(5)}
        />
      )}
      {step === 7 && (
        <JoinStepReview
          campaign={campaign}
          committedCampaignId={committedCampaignId}
          initialNotes={notesDraft ?? null}
          onSaveNotes={(notes) => saveCampaign({ notes })}
          onNotesChange={(value) => {
            setNotesDraft(value);
            notesDraftRef.current = value;
            persistState();
          }}
          onFinish={handleFinish}
          onBack={() => goToStep(6)}
          finishing={finishing}
          finishError={finishError}
          brandControlled={brandControlled}
          fulfilment={fulfilment}
          facebookCrosspost={facebookCrosspost}
          boostError={boostError}
          onSkipBoost={handleSkipBoostAndFinish}
        />
      )}
      {step > TOTAL_CREATE_STEPS && null}
    </CreateWizardShell>
  );
}
