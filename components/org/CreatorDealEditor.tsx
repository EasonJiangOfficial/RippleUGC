"use client";

/**
 * CreatorDealEditor — a community coach opens one of a student's UGC deals.
 *
 * Owner, 2026-11-03: "I want to be able to change whatever for them, add
 * deals, change info about deals". Owner, 2026-11-04: "just have their ugc
 * deals show up and then each ugc deal when I clikck into it has their
 * accounts or lets me link their accounts". Opened from the deal chip in
 * CreatorIdentityBlock, as a slideout titled with the deal's name:
 *
 *   Accounts          the deal's accounts, each with "Remove from deal"
 *   Link an account   their other accounts, or one added by username
 *                     (DealAccounts, components/org/CreatorAccountsPanel.tsx)
 *   Details           name, description, color (saved together)
 *   DealSettingsCard  the SAME card the student sees on their deal page:
 *                     Revenue Tracking, Hashtags & @mentions, Posting Target,
 *                     each with its own Edit and Save
 *   Archive UGC deal  with a confirm (restore lives in the Archived sheet).
 *                     No hard delete: archive keeps its posts, views and pay.
 *
 * A brand-sponsored deal (or any deal the coach can't edit) shows the same
 * card read-only under "The brand sets these terms.", with no Details and no
 * Archive.
 *
 * Every save is PATCH /api/org/members/[creatorId]/deals/[campaignId] with
 * only that section's fields and the version the editor holds
 * (`expectedUpdatedAt`). A 409 shows "This UGC deal changed since you opened
 * it." and `onReload` refetches; the newer version replaces the form.
 *
 * MONEY: the coach edits the pay terms (owner override, contract D4) but sees
 * no earnings: this page has no per-video pay data, so the card's earnings
 * breakdown and income outlook would read $0.00. They are hidden here (see
 * HIDE_EARNINGS).
 */
import { useCallback, useRef, useState } from "react";
import { Handshake } from "lucide-react";
import { SlideoutPanel } from "@/components/ui/SlideoutPanel";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/shadcn/card";
import { ColorPickerPanel } from "@/components/ui/ColorPicker";
import { DealSettingsCard } from "@/components/campaigns/DealSettingsCard";
import { DealSectionHeader } from "@/components/campaigns/RevenueTrackingCard";
import { useToast } from "@/lib/toast-context";
import {
  coachRequest,
  coachUrls,
  type ActiveDeal,
  type CoachDeal,
  type PartnerAccount,
  type StudentAccount,
} from "@/components/org/coach-api";
import { DAILY_MAX, DAILY_MIN, DEAL_NAME_MAX, FIELD_LABEL } from "@/components/org/CoachDealSheets";
import { DealAccounts } from "@/components/org/CreatorAccountsPanel";
import { SPONSORED_TERMS_NOTE } from "@/components/org/AddDealPanel";

const DESCRIPTION_MAX = 500;
export const DEAL_CHANGED = "This UGC deal changed since you opened it.";
/** Said after DEAL_CHANGED: the form now holds the newer values, the edit is gone. */
export const DEAL_RELOADED = "We loaded the latest version. Make your change again.";

/**
 * The card's earnings breakdown and income outlook are the STUDENT's money
 * view: on this page they would show $0.00 and fetch /api/finances as the
 * coach. Hide them and let the pay form take the full width.
 * ponytail: selector-based; a `showEarnings` prop on DealSettingsCard
 * (components/campaigns, not this unit's) is the real fix.
 */
const HIDE_EARNINGS =
  "[&_[data-testid=revenue-col-summary]]:hidden [&_[data-testid=campaign-income-outlook]]:hidden [&_[data-testid=revenue-col-form]]:col-span-full";

/* The card's own Cancel / Save look (components/campaigns/DealSettingsCard.tsx),
   so every editor in the slideout shares one button language. */
const CANCEL_CLS =
  "text-xs text-themed-dim hover:text-themed-muted border border-themed rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50";
const SAVE_CLS =
  "inline-flex items-center gap-1.5 text-xs text-[var(--color-success)] border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50";

export interface CreatorDealEditorProps {
  creatorId: string;
  /** The deal as the page payload has it now (adopted when a newer version arrives). */
  deal: ActiveDeal;
  open: boolean;
  onClose: () => void;
  /** A save landed: the server's new version of the deal. */
  onSaved: (deal: CoachDeal) => void;
  /** The deal was archived: the panel is closing. */
  onArchived: (deal: CoachDeal) => void;
  /** A 409: refetch the payload so the newer version flows back in. */
  onReload: () => void;
  /** Every live account of the student (the payload's studentAccounts). */
  accounts: readonly StudentAccount[];
  /** Deals an account may move off (see CreatorAccountsPanel's accountState). */
  movableDealIds: ReadonlySet<string>;
  /** The student's archived deals: an account left on one is on no UGC deal. */
  archivedDealIds?: ReadonlySet<string>;
  /** Every deal name the page knows. */
  dealNames: ReadonlyMap<string, string>;
  /** Legacy boosted accounts, listed read-only under "Link an account". */
  partnerAccounts?: readonly PartnerAccount[];
  /** An account was linked, removed, added or deleted: refetch. */
  onAccountsChanged: () => void;
  /** Open scrolled to "Link an account" (the "n accounts not on a UGC deal" flow). */
  focusLink?: boolean;
}

type Details = { name: string; description: string; color: string };
const detailsOf = (d: CoachDeal): Details => ({ name: d.name, description: d.description ?? "", color: d.color });

function payInitial(d: CoachDeal) {
  return {
    paymentPerVideo: d.paymentPerVideo,
    basePayMinViews: d.basePayMinViews,
    viewBonuses: d.viewBonuses ?? [],
    viewBonusMode: d.viewBonusMode,
    cpmRate: d.cpmRate,
    cpmViewUnit: d.cpmViewUnit,
    cpmCapViews: d.cpmCapViews,
    cpmMinViews: d.cpmMinViews,
    cpmTiers: d.cpmTiers,
    cpmMode: d.cpmMode,
    tierEvaluationMode: d.tierEvaluationMode,
    viewAggregationMode: d.viewAggregationMode,
    viewFreezeDays: d.viewFreezeDays,
    retainerEnabled: d.retainerEnabled,
    retainerAmount: d.retainerAmount,
    flatRateEnabled: d.flatRateEnabled,
    flatRateAmount: d.flatRateAmount,
  };
}

const NO_EARNINGS = { base: { count: 0, subtotal: 0 }, tiers: [], cpmTotal: 0 };

/** A section of the card the coach only reads (a brand's terms). */
const READ_ONLY_SECTION = {
  readOnly: true,
  editing: false,
  saving: false,
  onStartEditing: () => undefined,
  onCancel: () => undefined,
  onSave: () => undefined,
} as const;

type Section = "details" | "revenue" | "hashtags" | "target" | "archive";

export function CreatorDealEditor({
  creatorId,
  deal,
  open,
  onClose,
  onSaved,
  onArchived,
  onReload,
  accounts,
  movableDealIds,
  archivedDealIds,
  dealNames,
  partnerAccounts,
  onAccountsChanged,
  focusLink = false,
}: CreatorDealEditorProps) {
  const toast = useToast();
  // "Link an account" first: scroll to it once, when the slideout mounts it
  // (its body renders in a portal after the first commit, so a callback ref).
  const scrolled = useRef(false);
  const linkRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el || !focusLink || scrolled.current) return;
      scrolled.current = true;
      requestAnimationFrame(() => el.scrollIntoView?.({ block: "start" }));
    },
    [focusLink],
  );
  const [current, setCurrent] = useState<CoachDeal>(deal);
  const [details, setDetails] = useState<Details>(() => detailsOf(deal));
  const [editing, setEditing] = useState<Section | null>(null);
  const [hashtagsDraft, setHashtagsDraft] = useState("");
  const [targetDraft, setTargetDraft] = useState<number | string>(1);
  const [saving, setSaving] = useState<Section | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);

  // A newer version arrived (the reload after a 409, or another save): adopt
  // it during render. The refetch after our own save carries the version we
  // already hold, so an editor the coach opened since stays open.
  const [seen, setSeen] = useState(deal.updatedAt);
  if (deal.updatedAt !== seen) {
    setSeen(deal.updatedAt);
    if (deal.updatedAt !== current.updatedAt) {
      setCurrent(deal);
      setDetails(detailsOf(deal));
      setEditing(null);
    }
  }

  const patch = async (section: Section, fields: Record<string, unknown>) => {
    setSaving(section);
    setError(null);
    const res = await coachRequest<{ deal?: CoachDeal }>(
      coachUrls.deal(creatorId, current.id),
      "PATCH",
      { ...fields, expectedUpdatedAt: current.updatedAt },
      (status) => (status === 409 ? DEAL_CHANGED : "Could not save this UGC deal."),
    );
    setSaving(null);
    if (res.ok && res.body.deal) {
      setCurrent(res.body.deal);
      setDetails(detailsOf(res.body.deal));
      setEditing(null);
      toast.success("UGC deal saved");
      onSaved(res.body.deal);
      return;
    }
    if (!res.ok && res.status === 409) {
      setError(res.error === DEAL_CHANGED ? `${DEAL_CHANGED} ${DEAL_RELOADED}` : res.error);
      onReload();
      return;
    }
    setError(res.ok ? "Could not save this UGC deal." : res.error);
  };

  const name = details.name.trim();
  const description = details.description.trim();
  const changes: Partial<Details> = {};
  if (name !== current.name) changes.name = name;
  if (description !== (current.description ?? "").trim()) changes.description = description;
  if (details.color.toLowerCase() !== current.color.toLowerCase()) changes.color = details.color;
  const detailsDirty = Object.keys(changes).length > 0;
  const detailsValid = name.length > 0 && name.length <= DEAL_NAME_MAX && description.length <= DESCRIPTION_MAX;

  const archive = async () => {
    setSaving("archive");
    setError(null);
    const res = await coachRequest(coachUrls.archive(creatorId, current.id), "POST", undefined, "Could not archive this UGC deal.");
    setSaving(null);
    if (res.ok) {
      toast.success("UGC deal archived");
      onArchived(current);
      return;
    }
    setConfirmArchive(false);
    setError(res.error);
  };

  const idPrefix = `deal-${current.id}`;
  const editable = deal.editable;

  return (
    <SlideoutPanel open={open} onClose={onClose} title={current.name} width="max-w-4xl">
      <div className="space-y-4" data-testid="deal-editor" data-editable={editable}>
        {error && (
          <p
            role="alert"
            className="rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_8%,transparent)] px-4 py-3 text-body-sm text-[var(--color-danger)]"
            data-testid="deal-editor-error"
          >
            {error}
          </p>
        )}

        <DealAccounts
          ref={linkRef}
          creatorId={creatorId}
          deal={{ id: current.id, name: current.name, brandSponsored: deal.brandSponsored }}
          accounts={accounts}
          movableDealIds={movableDealIds}
          archivedDealIds={archivedDealIds}
          dealNames={dealNames}
          partnerAccounts={partnerAccounts}
          onChanged={onAccountsChanged}
        />

        {!editable ? (
          <div className="space-y-3" data-testid="deal-terms-readonly">
            <p className="text-body-sm text-themed-muted">{SPONSORED_TERMS_NOTE}</p>
            <div className={HIDE_EARNINGS}>
              <DealSettingsCard
                revenue={{
                  campaignId: current.id,
                  brandControlled: true,
                  brandLabel: "the brand",
                  editingRevenue: false,
                  onStartEditing: () => undefined,
                  onCancelEditing: () => undefined,
                  savingRevenue: false,
                  onSubmit: () => undefined,
                  payFormKey: `view:${current.updatedAt}`,
                  payFormInitial: payInitial(current),
                  videoCount: 0,
                  tierSummary: NO_EARNINGS,
                  payPerVideo: current.paymentPerVideo ?? 0,
                  cpmRateVal: current.cpmRate,
                  cpmViewUnitVal: current.cpmViewUnit,
                  grandTotal: 0,
                  retainerPerCycle: 0,
                }}
                hashtags={{ ...READ_ONLY_SECTION, value: current.defaultHashtags, draft: "", onDraftChange: () => undefined }}
                postingTarget={{ ...READ_ONLY_SECTION, dailyVideos: current.dailyVideos, draft: 1, onDraftChange: () => undefined }}
              />
            </div>
          </div>
        ) : (
          <>
            <Card className="p-5" data-testid="deal-details-card">
              <DealSectionHeader icon={<Handshake className="h-4 w-4" />} title="Details" />
              <form
                className="mt-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (detailsDirty && detailsValid) void patch("details", changes);
                }}
              >
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
                  <div className="min-w-0 space-y-3">
                    <div>
                      <label htmlFor={`${idPrefix}-name`} className={FIELD_LABEL}>
                        Name
                      </label>
                      <input
                        id={`${idPrefix}-name`}
                        value={details.name}
                        maxLength={DEAL_NAME_MAX}
                        onChange={(e) => setDetails((d) => ({ ...d, name: e.target.value }))}
                        className="glass-input h-10 w-full px-3 text-body-sm"
                        aria-invalid={name.length === 0 || undefined}
                      />
                    </div>
                    <div>
                      <label htmlFor={`${idPrefix}-description`} className={FIELD_LABEL}>
                        Description
                      </label>
                      <textarea
                        id={`${idPrefix}-description`}
                        value={details.description}
                        maxLength={DESCRIPTION_MAX}
                        rows={3}
                        onChange={(e) => setDetails((d) => ({ ...d, description: e.target.value }))}
                        className="glass-input block w-full resize-y px-3 py-2 text-body-sm"
                      />
                    </div>
                  </div>
                  <div>
                    <span className={FIELD_LABEL}>Color</span>
                    <ColorPickerPanel
                      value={details.color}
                      onChange={(color) => setDetails((d) => ({ ...d, color }))}
                      disabled={saving === "details"}
                      idPrefix={`${idPrefix}-color`}
                    />
                  </div>
                </div>
                {detailsDirty && (
                  <div className="mt-4 flex justify-end gap-2">
                    <button
                      type="button"
                      className={CANCEL_CLS}
                      disabled={saving === "details"}
                      onClick={() => setDetails(detailsOf(current))}
                    >
                      Cancel
                    </button>
                    <button type="submit" className={SAVE_CLS} disabled={!detailsValid || saving === "details"}>
                      {saving === "details" ? "Saving…" : "Save"}
                    </button>
                  </div>
                )}
              </form>
            </Card>

            <div className={HIDE_EARNINGS}>
              <DealSettingsCard
                revenue={{
                  campaignId: current.id,
                  brandControlled: false,
                  brandLabel: "",
                  editingRevenue: editing === "revenue",
                  onStartEditing: () => setEditing("revenue"),
                  onCancelEditing: () => setEditing(null),
                  savingRevenue: saving === "revenue",
                  onSubmit: (body) => void patch("revenue", body),
                  payFormKey: `${editing === "revenue" ? "edit" : "view"}:${current.updatedAt}`,
                  payFormInitial: payInitial(current),
                  videoCount: 0,
                  tierSummary: NO_EARNINGS,
                  payPerVideo: current.paymentPerVideo ?? 0,
                  cpmRateVal: current.cpmRate,
                  cpmViewUnitVal: current.cpmViewUnit,
                  grandTotal: 0,
                  retainerPerCycle: 0,
                }}
                hashtags={{
                  value: current.defaultHashtags,
                  readOnly: false,
                  editing: editing === "hashtags",
                  saving: saving === "hashtags",
                  draft: hashtagsDraft,
                  onDraftChange: setHashtagsDraft,
                  onStartEditing: () => {
                    setHashtagsDraft(current.defaultHashtags ?? "");
                    setEditing("hashtags");
                  },
                  onCancel: () => setEditing(null),
                  onSave: () => void patch("hashtags", { defaultHashtags: hashtagsDraft.trim() || null }),
                }}
                postingTarget={{
                  dailyVideos: current.dailyVideos,
                  readOnly: false,
                  editing: editing === "target",
                  saving: saving === "target",
                  draft: targetDraft,
                  onDraftChange: setTargetDraft,
                  onStartEditing: () => {
                    setTargetDraft(current.dailyVideos);
                    setEditing("target");
                  },
                  onCancel: () => setEditing(null),
                  onSave: () =>
                    void patch("target", {
                      dailyVideos: Math.min(DAILY_MAX, Math.max(DAILY_MIN, Math.round(Number(targetDraft) || 1))),
                    }),
                }}
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2 border-t border-themed pt-4">
              {confirmArchive ? (
                <>
                  <p className="mr-auto min-w-0 text-body-sm text-themed-muted">
                    Archive this UGC deal? Its posts, views and pay stay. You can restore it from Archived.
                  </p>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmArchive(false)}>
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    isLoading={saving === "archive"}
                    onClick={() => void archive()}
                  >
                    Archive
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-[var(--color-danger)] hover:text-[var(--color-danger)]"
                  onClick={() => setConfirmArchive(true)}
                >
                  Archive UGC deal
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </SlideoutPanel>
  );
}
