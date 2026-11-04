"use client";

/**
 * AddDealPanel — a community coach adds a UGC deal for a student.
 *
 * Owner, 2026-11-04, on the old three-field sheet: "why isn't there a selector
 * of pre-existing open deals? It should just match the same type of flow as
 * when you create a normal UGC campaign traditionally on the creator side ...
 * fit the other stuff in one component popup."
 *
 * The creator's own "New UGC Deal" flow, in one slideout, every step a
 * stacked section (components/campaigns/CampaignsPageContent.tsx's tabs and
 * join cards; app/campaigns/new and app/campaigns/join's steps):
 *
 *   Join a UGC deal  the open deals the STUDENT can join, searchable. Picking
 *                    one opens it below:
 *                      brand-sponsored  the brand's terms, read-only
 *                      not sponsored    Details + Revenue Tracking, editable,
 *                                       prefilled from the deal
 *                    then Accounts, then "Join for <first name>".
 *   Create your own  Details (name, color, posts per day, hashtags), Revenue
 *                    Tracking (the student's own pay form), Accounts, then
 *                    "Add UGC deal". One POST carries everything.
 *
 * Accounts: the student's live accounts as checkboxes. Zero is fine. An
 * account on another of their deals moves; one on a deal the coach can't
 * change is shown, never offered; tracking-only accounts never go on a
 * brand-sponsored deal (the server refuses it too: refusesTrackingOnlyOnBrandDeal).
 *
 * A refusal stays on screen as the server wrote it. Accounts the server could
 * not move are listed after the deal is added, before the panel closes.
 */
import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { Building2, DollarSign, Handshake, Minus, Plus, UserRoundCog } from "lucide-react";
import { SlideoutPanel } from "@/components/ui/SlideoutPanel";
import { Tabs, type TabItem } from "@/components/ui/Tabs";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/shadcn/card";
import { ColorPickerPanel, DEFAULT_COLOR } from "@/components/ui/ColorPicker";
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import { PayStructureForm, type PayStructureValues } from "@/components/campaigns/PayStructureForm";
import { DealSectionHeader } from "@/components/campaigns/RevenueTrackingCard";
import { PlatformMark } from "@/components/org/CreatorPostSlideout";
import { LOCKED_REASON, TRACKING_CHIP, TRACKING_TITLE } from "@/components/org/CreatorAccountsPanel";
import { DAILY_MAX, DAILY_MIN, DEAL_NAME_MAX, FIELD_LABEL } from "@/components/org/CoachDealSheets";
import {
  coachRequest,
  coachUrls,
  readBindErrors,
  type AddedDealBody,
  type BindError,
  type CoachDeal,
  type JoinableDeal,
  type StudentAccount,
} from "@/components/org/coach-api";
import { countHashtags, MAX_HASHTAGS } from "@/lib/hashtags";
import { readableForeground } from "@/lib/brand-theme";
import { formatCompactCount } from "@/lib/format-views";
import { formatHandle } from "@/lib/platform-display";
import { DEFAULT_VIEW_FREEZE_DAYS } from "@/lib/view-freeze-defaults";
import { PREVIEW_LOAD_TIMEOUT_MS } from "@/components/campaigns/wizard/join-wizard-core";

type AddTab = "join" | "create";
/** The creator's own tab labels (CampaignsPageContent's CREATE_MODAL_TABS). */
const ADD_TABS: readonly TabItem<AddTab>[] = [
  { id: "join", label: "Join a UGC deal" },
  { id: "create", label: "Create your own" },
];

export const SPONSORED_TERMS_NOTE = "The brand sets these terms.";
export const TRACKING_ON_BRAND_DEAL = "Tracking-only accounts can't go on a brand-sponsored UGC deal.";
export const NO_OPEN_DEALS = "No open UGC deals to join right now.";
const CAP_HINT = "To archive one, open that UGC deal from its chip.";

const STEP_BUTTON =
  "grid h-9 w-9 place-content-center rounded-control surface-secondary text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const LINK_BUTTON =
  "rounded-control font-medium text-[var(--color-primary)] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** A deal the coach just added or joined for the student. */
export interface AddedDeal {
  /** True when the deal exists but an account bind or the pay write did not land; the panel says which. */
  partial?: boolean;
  id: string;
  name: string;
  /** Joined, not created. */
  joined: boolean;
  /** The coach-editable deal; null on a brand-sponsored join (the coach can't edit it). */
  deal: CoachDeal | null;
}

export interface AddDealPanelProps {
  creatorId: string;
  /** "Maya": the student's first name, or their handle. */
  firstName: string;
  open: boolean;
  onClose: () => void;
  /** The student's live accounts (the page payload's studentAccounts). */
  accounts: readonly StudentAccount[];
  /** Deals an account may move off: the coach-editable ones and the archived ones. */
  movableDealIds: ReadonlySet<string>;
  /** Every deal name the page knows, to say where an account is now. */
  dealNames: ReadonlyMap<string, string>;
  /** The deal exists now: refetch, select its chip. */
  onAdded: (added: AddedDeal) => void;
  /** The coach is done here: close, and open the editor when there is one. */
  onFinished: (added: AddedDeal) => void;
}

// ── The creator's join-card pay line (components/campaigns/CampaignsPageContent.tsx) ──

/** Compact view count (100000 → 100K). */
function fmtViews(n: number): string {
  return formatCompactCount(n).replace(/\.0(?=[KMB]$)/, "");
}

/** One-line pay summary, the creator's join card's rule. */
export function joinPaySummary(j: Pick<JoinableDeal, "cpmRate" | "cpmViewUnit" | "cpmCapViews" | "paymentPerVideo" | "basePayMinViews">): string {
  if (j.cpmRate != null) {
    const cap = j.cpmCapViews ? ` · cap ${fmtViews(j.cpmCapViews)}` : "";
    return `$${j.cpmRate} per ${fmtViews(j.cpmViewUnit)} views${cap}`;
  }
  if (j.paymentPerVideo != null) {
    const min = j.basePayMinViews > 0 ? ` · min ${fmtViews(j.basePayMinViews)} views` : "";
    return `$${j.paymentPerVideo}/video${min}`;
  }
  return "No base pay set";
}

function bonusSummary(j: Pick<JoinableDeal, "viewBonuses">): string | null {
  return j.viewBonuses.length > 0 ? j.viewBonuses.map((b) => `${fmtViews(b.views)} → +$${b.bonus}`).join(" · ") : null;
}

// ── Form values ──────────────────────────────────────────────────────────────

type Draft = { name: string; color: string; daily: number; hashtags: string };

const EMPTY_DRAFT: Draft = { name: "", color: DEFAULT_COLOR, daily: 1, hashtags: "" };

const clampDaily = (n: number) => Math.min(DAILY_MAX, Math.max(DAILY_MIN, Math.round(n)));

const NEW_PAY: PayStructureValues = {
  paymentPerVideo: null,
  basePayMinViews: 0,
  viewBonuses: [],
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmMinViews: null,
  // [] and the freeze default, not null: an untouched form submits exactly
  // these, so `changedPay` can tell what the coach changed.
  cpmTiers: [],
  cpmMode: "ADD",
  tierEvaluationMode: "PER_VIDEO",
  viewAggregationMode: "HIGHEST",
  viewFreezeDays: DEFAULT_VIEW_FREEZE_DAYS,
  retainerEnabled: false,
  retainerAmount: null,
  flatRateEnabled: false,
  flatRateAmount: null,
};

/**
 * The pay form's starting values for an open deal: the master's real pay, as
 * an untouched form would submit it. A lane that is off reads as the form
 * clears it (CPM off: no rate, tiers, cap or floor, per-video tiers; retainer
 * or flat rate off: no amount), and an unset freeze window as the default the
 * field shows. So a form left alone diffs to nothing, and the replica keeps
 * the master's values.
 */
export function payOf(j: JoinableDeal): PayStructureValues {
  // The server always sends the whole pay (coachJoinableDeals); a row without
  // it reads as the form's defaults.
  const tiers = j.cpmTiers ?? [];
  const cpmOn = (j.cpmRate !== null && j.cpmRate > 0) || tiers.length > 0;
  const retainerOn = j.retainerEnabled ?? false;
  const flatOn = j.flatRateEnabled ?? false;
  return {
    paymentPerVideo: j.paymentPerVideo,
    basePayMinViews: j.basePayMinViews,
    viewBonuses: j.viewBonuses,
    viewBonusMode: j.viewBonusMode ?? NEW_PAY.viewBonusMode,
    cpmRate: cpmOn ? j.cpmRate : null,
    cpmViewUnit: j.cpmViewUnit,
    cpmCapViews: cpmOn ? j.cpmCapViews : null,
    cpmMinViews: cpmOn ? (j.cpmMinViews ?? null) : null,
    cpmTiers: cpmOn ? tiers : [],
    cpmMode: j.cpmMode ?? NEW_PAY.cpmMode,
    tierEvaluationMode: cpmOn ? (j.tierEvaluationMode ?? NEW_PAY.tierEvaluationMode) : "PER_VIDEO",
    viewAggregationMode: j.viewAggregationMode ?? NEW_PAY.viewAggregationMode,
    viewFreezeDays: j.viewFreezeDays ?? DEFAULT_VIEW_FREEZE_DAYS,
    retainerEnabled: retainerOn,
    retainerAmount: retainerOn ? (j.retainerAmount ?? null) : null,
    flatRateEnabled: flatOn,
    flatRateAmount: flatOn ? (j.flatRateAmount ?? null) : null,
  };
}

/**
 * Only the pay fields that differ from `from` (the deal's own pay, {@link payOf}).
 * A field left alone is left to the deal; a choice the coach makes that differs
 * from the deal's is always sent, whatever the form's defaults are.
 */
export function changedPay(body: Record<string, unknown>, from: PayStructureValues): Record<string, unknown> {
  const before = from as unknown as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(body).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(before[k] ?? null)),
  );
}

/** A join's edits: every field that differs from the open deal. */
function joinEdits(j: JoinableDeal, d: Draft, pay: Record<string, unknown>): Record<string, unknown> {
  const edits: Record<string, unknown> = {};
  const name = d.name.trim();
  if (name !== j.name) edits.name = name;
  if (d.color.toLowerCase() !== j.color.toLowerCase()) edits.color = d.color;
  if (d.daily !== j.dailyVideos) edits.dailyVideos = d.daily;
  const tags = d.hashtags.trim() || null;
  if (tags !== (j.defaultHashtags?.trim() || null)) edits.defaultHashtags = tags;
  return { ...edits, ...changedPay(pay, payOf(j)) };
}

/** The response's deal, as the page uses it. */
function toAdded(raw: AddedDealBody["deal"], joined: boolean, sponsored: boolean): AddedDeal | null {
  if (!raw || typeof raw.id !== "string") return null;
  const isSponsored = raw.brandSponsored ?? sponsored;
  const editable = !isSponsored && typeof raw.updatedAt === "string" && typeof raw.color === "string";
  return { id: raw.id, name: raw.name ?? "", joined, deal: editable ? (raw as CoachDeal) : null };
}

type Send = (
  url: string,
  body: Record<string, unknown>,
  ctx: { joined: boolean; sponsored: boolean; fallback: (status: number) => string },
) => Promise<{ ok: true } | { ok: false; error: string; code?: string }>;

// ── The panel ────────────────────────────────────────────────────────────────

export function AddDealPanel(p: AddDealPanelProps) {
  const [tab, setTab] = useState<AddTab>("join");
  const [saving, setSaving] = useState(false);
  // The deal is added, and some picked accounts did not move: say which.
  // `payError`: a create whose pay did not save; the deal exists with default pay.
  const [result, setResult] = useState<{ added: AddedDeal; bindErrors: BindError[]; payError: string | null } | null>(
    null,
  );

  const send: Send = async (url, body, ctx) => {
    setSaving(true);
    const res = await coachRequest<AddedDealBody>(url, "POST", body, ctx.fallback);
    setSaving(false);
    if (!res.ok) return { ok: false, error: res.error, code: res.code };
    const added = toAdded(res.body.deal, ctx.joined, ctx.sponsored);
    if (!added) return { ok: false, error: ctx.fallback(res.status) };
    const bindErrors = readBindErrors(res.body.bindErrors);
    const payError = typeof res.body.payError === "string" && res.body.payError ? res.body.payError : null;
    const partial = bindErrors.length > 0 || Boolean(payError);
    p.onAdded({ ...added, partial });
    // The deal exists either way (the page refetches), but a lost pay write is
    // not a success: stay on screen and say so before the panel closes.
    if (partial) setResult({ added, bindErrors, payError });
    else p.onFinished(added);
    return { ok: true };
  };

  const shared = { ...p, saving, send };

  return (
    <SlideoutPanel open={p.open} onClose={p.onClose} title={`Add a UGC deal for ${p.firstName}`} width="max-w-2xl">
      <div className="space-y-5" data-testid="add-deal-panel">
        {result ? (
          <BindResult {...result} accounts={p.accounts} onDone={() => p.onFinished(result.added)} />
        ) : (
          <>
            <Tabs
              items={ADD_TABS}
              value={tab}
              onChange={setTab}
              variant="segmented"
              label="Join or create a UGC deal"
            />
            {/* Both stay mounted: switching tabs never loses what was typed. */}
            <div role="tabpanel" aria-label="Join a UGC deal" hidden={tab !== "join"}>
              <JoinTab {...shared} onCreateInstead={() => setTab("create")} />
            </div>
            <div role="tabpanel" aria-label="Create your own" hidden={tab !== "create"}>
              <CreateTab {...shared} />
            </div>
          </>
        )}
      </div>
    </SlideoutPanel>
  );
}

type Shared = AddDealPanelProps & { saving: boolean; send: Send };

// ── Join a UGC deal ──────────────────────────────────────────────────────────

type ListState = { kind: "loading" } | { kind: "error" } | { kind: "ready"; deals: JoinableDeal[] };

function JoinTab(p: Shared & { onCreateInstead: () => void }) {
  const [list, setList] = useState<ListState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState("");
  const [pickedId, setPickedId] = useState<string | null>(null);
  const { creatorId } = p;

  useEffect(() => {
    let live = true;
    // A request that never answers ends in the error card with Retry, as the
    // creator's join wizard does (PREVIEW_LOAD_TIMEOUT_MS), not an endless "Loading".
    const timer = setTimeout(() => {
      if (!live) return;
      live = false;
      setList({ kind: "error" });
    }, PREVIEW_LOAD_TIMEOUT_MS);
    void coachRequest<{ deals?: JoinableDeal[] }>(coachUrls.joinable(creatorId), "GET", undefined, "").then((res) => {
      if (!live) return;
      live = false;
      clearTimeout(timer);
      setList(res.ok && Array.isArray(res.body.deals) ? { kind: "ready", deals: res.body.deals } : { kind: "error" });
    });
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [creatorId, attempt]);

  if (list.kind === "loading") {
    return <p className="py-6 text-center text-sm text-themed-dim">Loading open UGC deals…</p>;
  }
  if (list.kind === "error") {
    return (
      <div role="alert" className="flex flex-col items-center gap-3 py-6 text-center">
        <p className="text-sm text-themed-muted">Couldn&apos;t load open UGC deals.</p>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => {
            setList({ kind: "loading" });
            setAttempt((n) => n + 1);
          }}
        >
          Retry
        </Button>
      </div>
    );
  }
  if (list.deals.length === 0) {
    return (
      <div className="space-y-1.5 py-6 text-center" data-testid="join-empty">
        <p className="text-sm text-themed-muted">{NO_OPEN_DEALS}</p>
        <p className="text-xs text-themed-dim">
          You can still{" "}
          <button type="button" onClick={p.onCreateInstead} className={LINK_BUTTON}>
            create your own
          </button>
          .
        </p>
      </div>
    );
  }

  const picked = list.deals.find((d) => d.id === pickedId) ?? null;
  if (picked) {
    return (
      <div className="space-y-4">
        <JoinableRow deal={picked} onChange={() => setPickedId(null)} />
        <JoinPicked key={picked.id} deal={picked} {...p} />
      </div>
    );
  }

  const q = search.trim().toLowerCase();
  const shown = q
    ? list.deals.filter(
        (j) =>
          j.name.toLowerCase().includes(q) ||
          j.brandLabel.toLowerCase().includes(q) ||
          (j.niche?.toLowerCase().includes(q) ?? false),
      )
    : list.deals;

  return (
    <div className="space-y-3">
      <input
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        aria-label="Search open UGC deals"
        placeholder="Search by UGC deal, brand, or niche…"
        className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:border-[var(--color-primary)] focus:outline-none"
      />
      {shown.length === 0 ? (
        <p className="py-6 text-center text-sm text-themed-dim">No UGC deals match &ldquo;{search.trim()}&rdquo;.</p>
      ) : (
        <ul className="space-y-2" aria-label="Open UGC deals">
          {shown.map((j) => (
            <li key={j.id}>
              <JoinableRow deal={j} onPick={() => setPickedId(j.id)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The creator's join card, as a pick: logo or color tile, name, niche, brand,
 * pay and view bonuses. Once picked, the pay and bonuses live in the section
 * below only (one home per figure).
 */
function JoinableRow({ deal: j, onPick, onChange }: { deal: JoinableDeal; onPick?: () => void; onChange?: () => void }) {
  const bonuses = onPick ? bonusSummary(j) : null;
  const body = (
    <>
      <ImageWithFallback
        src={j.logoUrl}
        alt=""
        className="h-9 w-9 shrink-0 rounded-lg border border-themed object-cover"
        fallback={
          <span
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-sm font-semibold"
            style={{ backgroundColor: j.color, color: readableForeground(j.color) }}
          >
            {j.name.charAt(0).toUpperCase()}
          </span>
        }
      />
      <span className="min-w-0 flex-1">
        {/* The name wraps to two lines before it truncates: a phone row has
            room for little more than the niche pill. */}
        <span className="flex items-start gap-2">
          <span className="line-clamp-2 min-w-0 break-words text-sm font-medium text-themed" title={j.name}>
            {j.name}
          </span>
          {j.niche && (
            <span className="mt-px shrink-0 rounded-full bg-[color-mix(in_srgb,var(--color-success)_14%,transparent)] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[var(--color-success)]">
              {j.niche}
            </span>
          )}
        </span>
        <span className="block truncate text-xs text-themed-dim">{j.brandLabel}</span>
        {onPick && (
          <span className="nums mt-0.5 block text-xs text-themed">
            <Segments text={joinPaySummary(j)} />
          </span>
        )}
        {bonuses && (
          <span className="nums mt-0.5 block text-xs text-themed-muted">
            <Segments text={`Bonuses: ${bonuses}`} />
          </span>
        )}
      </span>
    </>
  );
  const frame = "flex w-full items-center gap-3 rounded-xl border p-3 text-left";
  if (onPick) {
    return (
      <button
        type="button"
        onClick={onPick}
        className={`${frame} border-themed transition-colors duration-state ease-state hover:border-[color-mix(in_srgb,var(--color-primary)_52%,transparent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
        data-testid="joinable-row"
      >
        {body}
      </button>
    );
  }
  return (
    <div
      className={`${frame} border-[color-mix(in_srgb,var(--color-primary)_52%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)]`}
      data-testid="joinable-picked"
    >
      {body}
      <Button type="button" variant="ghost" size="sm" onClick={onChange} aria-label={`Change UGC deal (${j.name})`}>
        Change
      </Button>
    </div>
  );
}

/** A " · " list that wraps between its parts, never inside a figure. */
function Segments({ text }: { text: string }) {
  return (
    <>
      {text.split(" · ").map((part, i) => (
        <span key={i} className="whitespace-nowrap">
          {i > 0 && " · "}
          {part}
        </span>
      ))}
    </>
  );
}

function JoinPicked({ deal: j, ...p }: Shared & { deal: JoinableDeal }) {
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const ids = useId();
  const sponsored = j.brandSponsored;

  const join = async (edits: Record<string, unknown> | null, accountIds: string[]) => {
    setError(null);
    const res = await p.send(
      coachUrls.join(p.creatorId),
      {
        masterId: j.id,
        ...(edits && Object.keys(edits).length > 0 ? { edits } : {}),
        ...(accountIds.length > 0 ? { accountIds } : {}),
      },
      {
        joined: true,
        sponsored,
        fallback: (s) =>
          s === 409
            ? "They already have this UGC deal."
            : s === 404
              ? "This UGC deal is no longer open."
              : "Could not join this UGC deal.",
      },
    );
    if (!res.ok) setError(res.error);
  };

  const label = `Join for ${p.firstName}`;

  if (!sponsored) {
    return (
      <DealForm
        idPrefix={`${ids}-join`}
        initial={{ name: j.name, color: j.color, daily: j.dailyVideos, hashtags: j.defaultHashtags ?? "" }}
        pay={payOf(j)}
        primaryLabel={label}
        error={error}
        onSubmit={(d, pay, accountIds) => void join(joinEdits(j, d, pay), accountIds)}
        {...p}
      />
    );
  }

  const usable = selectable(p.accounts, true, p.movableDealIds);
  return (
    <div className="space-y-4">
      <Card className="p-5" data-testid="sponsored-terms">
        <DealSectionHeader icon={<Building2 className="h-4 w-4" />} title="Terms" />
        <p className="mt-3 text-body-sm text-themed-muted">{SPONSORED_TERMS_NOTE}</p>
        <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
          <Term label="Hashtags & @mentions">
            {j.defaultHashtags?.trim() || <span className="text-themed-dim">None</span>}
          </Term>
          <Term label="Posts per day">{j.dailyVideos}</Term>
        </dl>
      </Card>
      {/* The whole pay structure, read-only: the creator's brand-sponsored join
          shows its pay step the same way (app/campaigns/join, readOnly). */}
      <Card className="p-5" data-testid="sponsored-pay">
        <DealSectionHeader money icon={<DollarSign className="h-4 w-4" />} title="Revenue Tracking" />
        <div className="mt-4">
          <PayStructureForm initial={payOf(j)} saving={false} readOnly onSubmit={() => undefined} />
        </div>
      </Card>
      <AccountsCard
        accounts={p.accounts}
        sponsored
        movableDealIds={p.movableDealIds}
        dealNames={p.dealNames}
        picked={picked}
        onPickedChange={setPicked}
      />
      <Footer
        label={label}
        error={error}
        saving={p.saving}
        disabled={false}
        onPrimary={() => void join(null, [...picked].filter((id) => usable.has(id)))}
        onCancel={p.onClose}
      />
    </div>
  );
}

function Term({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-label text-themed-muted">{label}</dt>
      <dd className="nums mt-0.5 break-words text-body-sm text-themed">{children}</dd>
    </div>
  );
}

// ── Create your own ──────────────────────────────────────────────────────────

function CreateTab(p: Shared) {
  const ids = useId();
  const [error, setError] = useState<string | null>(null);
  // The student's plan cap refused: another try can only fail the same way.
  const [capped, setCapped] = useState(false);

  const create = async (d: Draft, pay: Record<string, unknown>, accountIds: string[]) => {
    setError(null);
    const tags = d.hashtags.trim();
    const res = await p.send(
      coachUrls.deals(p.creatorId),
      {
        name: d.name.trim(),
        color: d.color,
        dailyVideos: d.daily,
        ...(tags ? { defaultHashtags: tags } : {}),
        ...pay,
        ...(accountIds.length > 0 ? { accountIds } : {}),
      },
      { joined: false, sponsored: false, fallback: () => "Could not add this UGC deal." },
    );
    if (res.ok) return;
    setError(res.error);
    setCapped(res.code === "DEAL_CAP");
  };

  return (
    <DealForm
      idPrefix={`${ids}-create`}
      initial={EMPTY_DRAFT}
      pay={NEW_PAY}
      primaryLabel="Add UGC deal"
      error={error}
      capped={capped}
      onSubmit={(d, pay, accountIds) => void create(d, pay, accountIds)}
      {...p}
    />
  );
}

// ── The editable deal: Create, and an open deal's join ───────────────────────

function DealForm({
  idPrefix,
  initial,
  pay,
  primaryLabel,
  error,
  capped = false,
  onSubmit,
  ...p
}: Shared & {
  idPrefix: string;
  initial: Draft;
  pay: PayStructureValues;
  primaryLabel: string;
  error: string | null;
  capped?: boolean;
  onSubmit: (draft: Draft, pay: Record<string, unknown>, accountIds: string[]) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [dailyText, setDailyText] = useState(String(initial.daily));
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  // The pay form's own submit runs the save (it validates and builds the pay
  // body); its action slot is portalled to the end of the panel, under Accounts.
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);

  const name = draft.name.trim();
  const nameOk = name.length > 0 && name.length <= DEAL_NAME_MAX;
  const usable = selectable(p.accounts, false, p.movableDealIds);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const step = (n: number) => {
    const v = clampDaily(n);
    set({ daily: v });
    setDailyText(String(v));
  };

  return (
    <div className="space-y-4">
      <Card className="p-5" data-testid="add-deal-details">
        <DealSectionHeader icon={<Handshake className="h-4 w-4" />} title="Details" />
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
          <div className="min-w-0 space-y-3">
            <div>
              <label htmlFor={`${idPrefix}-name`} className={FIELD_LABEL}>
                Name
              </label>
              <input
                id={`${idPrefix}-name`}
                value={draft.name}
                maxLength={DEAL_NAME_MAX}
                onChange={(e) => set({ name: e.target.value })}
                placeholder="e.g. Study Content"
                className="glass-input h-10 w-full px-3 text-body-sm"
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <label htmlFor={`${idPrefix}-daily`} className="text-label text-themed-muted">
                Posts per day
              </label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => step(draft.daily - 1)}
                  disabled={draft.daily <= DAILY_MIN}
                  aria-label="Fewer posts per day"
                  className={STEP_BUTTON}
                >
                  <Minus className="h-4 w-4" aria-hidden />
                </button>
                <input
                  id={`${idPrefix}-daily`}
                  type="number"
                  inputMode="numeric"
                  min={DAILY_MIN}
                  max={DAILY_MAX}
                  step={1}
                  value={dailyText}
                  onChange={(e) => {
                    setDailyText(e.target.value);
                    const n = Number(e.target.value);
                    if (e.target.value !== "" && Number.isFinite(n)) set({ daily: clampDaily(n) });
                  }}
                  onBlur={() => setDailyText(String(draft.daily))}
                  className="glass-input nums h-9 w-14 px-1 text-center text-body-sm [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                />
                <button
                  type="button"
                  onClick={() => step(draft.daily + 1)}
                  disabled={draft.daily >= DAILY_MAX}
                  aria-label="More posts per day"
                  className={STEP_BUTTON}
                >
                  <Plus className="h-4 w-4" aria-hidden />
                </button>
              </div>
            </div>
            <div>
              <label htmlFor={`${idPrefix}-tags`} className={FIELD_LABEL}>
                Hashtags & @mentions
              </label>
              <input
                id={`${idPrefix}-tags`}
                value={draft.hashtags}
                onChange={(e) => {
                  // Over the limit only refuses a change that ADDS a tag: a
                  // deal prefilled with more can still be trimmed down.
                  const n = countHashtags(e.target.value);
                  if (n <= MAX_HASHTAGS || n <= countHashtags(draft.hashtags)) set({ hashtags: e.target.value });
                }}
                placeholder="#brand #ugc @brand"
                className="glass-input h-10 w-full px-3 text-body-sm"
              />
              <p className="mt-1 text-caption text-themed-dim">{`Up to ${MAX_HASHTAGS} hashtags. @mentions don't count.`}</p>
            </div>
          </div>
          <div>
            <span className={FIELD_LABEL}>Color</span>
            <ColorPickerPanel value={draft.color} onChange={(color) => set({ color })} idPrefix={`${idPrefix}-color`} />
          </div>
        </div>
      </Card>

      <Card className="p-5" data-testid="add-deal-revenue">
        <DealSectionHeader money icon={<DollarSign className="h-4 w-4" />} title="Revenue Tracking" />
        <div className="mt-4">
          <PayStructureForm
            initial={pay}
            saving={p.saving}
            onSubmit={(body) => onSubmit(draft, body, [...picked].filter((id) => usable.has(id)))}
            renderActions={({ submit, invalid }) =>
              footer &&
              createPortal(
                <Footer
                  label={primaryLabel}
                  error={error}
                  capped={capped}
                  saving={p.saving}
                  disabled={!nameOk || invalid || capped}
                  onPrimary={submit}
                  onCancel={p.onClose}
                />,
                footer,
              )
            }
          />
        </div>
      </Card>

      <AccountsCard
        accounts={p.accounts}
        sponsored={false}
        movableDealIds={p.movableDealIds}
        dealNames={p.dealNames}
        picked={picked}
        onPickedChange={setPicked}
      />
      <div ref={setFooter} />
    </div>
  );
}

function Footer({
  label,
  error,
  capped = false,
  saving,
  disabled,
  onPrimary,
  onCancel,
}: {
  label: string;
  error: string | null;
  capped?: boolean;
  saving: boolean;
  disabled: boolean;
  onPrimary: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="space-y-3 border-t border-themed pt-4">
      {error && (
        <p
          role="alert"
          className="rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_8%,transparent)] px-4 py-3 text-body-sm text-[var(--color-danger)]"
          data-testid="add-deal-error"
        >
          {error}
          {capped && (
            <span className="mt-1 block text-caption text-themed-muted" data-testid="add-deal-cap-hint">
              {CAP_HINT}
            </span>
          )}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" onClick={onPrimary} disabled={disabled || saving} isLoading={saving}>
          {label}
        </Button>
      </div>
    </div>
  );
}

// ── Accounts ─────────────────────────────────────────────────────────────────

type AccountState =
  | { kind: "free" }
  | { kind: "moves"; dealName: string }
  | { kind: "locked"; dealName: string | null }
  | { kind: "tracking-blocked"; dealName: string | null };

function accountState(
  a: StudentAccount,
  sponsored: boolean,
  movable: ReadonlySet<string>,
  dealNames: ReadonlyMap<string, string> = new Map(),
): AccountState {
  // On a deal the coach can't change (a brand's): only the student moves it.
  if (a.campaignId !== null && !movable.has(a.campaignId)) {
    return { kind: "locked", dealName: dealNames.get(a.campaignId) ?? null };
  }
  if (sponsored && a.kind === "TRACKING") {
    return { kind: "tracking-blocked", dealName: a.campaignId ? (dealNames.get(a.campaignId) ?? "another UGC deal") : null };
  }
  if (a.campaignId !== null) return { kind: "moves", dealName: dealNames.get(a.campaignId) ?? "another UGC deal" };
  return { kind: "free" };
}

/** The ids the coach may pick; a pick that became unusable (the deal changed) is dropped at send. */
function selectable(accounts: readonly StudentAccount[], sponsored: boolean, movable: ReadonlySet<string>): ReadonlySet<string> {
  return new Set(
    accounts.filter((a) => {
      const k = accountState(a, sponsored, movable).kind;
      return k === "free" || k === "moves";
    }).map((a) => a.id),
  );
}

function AccountsCard({
  accounts,
  sponsored,
  movableDealIds,
  dealNames,
  picked,
  onPickedChange,
}: {
  accounts: readonly StudentAccount[];
  sponsored: boolean;
  movableDealIds: ReadonlySet<string>;
  dealNames: ReadonlyMap<string, string>;
  picked: ReadonlySet<string>;
  onPickedChange: (next: ReadonlySet<string>) => void;
}) {
  const toggle = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    onPickedChange(next);
  };
  const blockedTracking = sponsored && accounts.some((a) => a.kind === "TRACKING");

  return (
    <Card className="p-5" data-testid="add-deal-accounts">
      <DealSectionHeader icon={<UserRoundCog className="h-4 w-4" />} title="Accounts" />
      <p className="mt-3 text-body-sm text-themed-muted">
        {accounts.length === 0 ? "They have no accounts yet. You can add one later." : "Optional. Pick the accounts for this UGC deal."}
      </p>
      {blockedTracking && (
        <p className="mt-1 text-body-sm text-themed-muted" data-testid="tracking-blocked-note">
          {TRACKING_ON_BRAND_DEAL}
        </p>
      )}
      {accounts.length > 0 && (
        <ul className="mt-3 divide-y divide-[var(--glass-border)]" aria-label="Their accounts">
          {accounts.map((a) => {
            const state = accountState(a, sponsored, movableDealIds, dealNames);
            const disabled = state.kind === "locked" || state.kind === "tracking-blocked";
            const checked = !disabled && picked.has(a.id);
            const handle = formatHandle(a.username);
            const note =
              state.kind === "locked"
                ? state.dealName
                  ? `On ${state.dealName}. Only the student can move it.`
                  : LOCKED_REASON
                : state.kind === "moves"
                  ? checked
                    ? `On ${state.dealName}; it will move here.`
                    : `On ${state.dealName}`
                  : state.kind === "tracking-blocked" && state.dealName
                    ? `On ${state.dealName}`
                    : null;
            return (
              <li key={a.id} data-testid="pick-account-row" data-state={state.kind}>
                <label
                  className={`flex items-start gap-3 py-2.5 ${disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={(e) => toggle(a.id, e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <PlatformMark platform={a.platform} className="h-4 w-4" />
                      <span className="min-w-0 truncate text-body-sm font-medium text-themed" title={handle}>
                        {handle}
                      </span>
                      {a.kind === "TRACKING" && (
                        <span className={TRACKING_CHIP} title={TRACKING_TITLE}>
                          Tracking only
                        </span>
                      )}
                    </span>
                    {note && <span className="mt-0.5 block text-caption text-themed-muted">{note}</span>}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

// ── After the add: accounts the server did not move ──────────────────────────

function BindResult({
  added,
  bindErrors,
  payError,
  accounts,
  onDone,
}: {
  added: AddedDeal;
  bindErrors: BindError[];
  payError: string | null;
  accounts: readonly StudentAccount[];
  onDone: () => void;
}) {
  const handleOf = (id: string) => {
    const a = accounts.find((x) => x.id === id);
    return a ? formatHandle(a.username) : "An account";
  };
  const warn =
    "rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] px-4 py-3 text-body-sm";
  return (
    <div className="space-y-4" data-testid="add-deal-bind-errors">
      <div role="status" className="space-y-1">
        <p className="text-body-sm font-semibold text-themed">{`${added.name} is ${added.joined ? "joined" : "added"}${payError ? ", but its pay did not save" : ""}.`}</p>
        {bindErrors.length > 0 && <p className="text-body-sm text-themed-muted">These accounts did not move:</p>}
      </div>
      {payError && (
        <p role="alert" className={warn} data-testid="add-deal-pay-error">
          <span className="text-themed">{payError}</span>
          <span className="text-themed-muted"> It has the default pay. Open the UGC deal to set it.</span>
        </p>
      )}
      <ul className="space-y-2">
        {bindErrors.map((b) => (
          <li key={b.accountId} className={warn}>
            <span className="font-medium text-themed">{handleOf(b.accountId)}</span>
            <span className="text-themed-muted">{`: ${b.error}`}</span>
          </li>
        ))}
      </ul>
      <div className="flex justify-end border-t border-themed pt-4">
        <Button type="button" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}
