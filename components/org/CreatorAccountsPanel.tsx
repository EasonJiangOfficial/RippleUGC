"use client";

/**
 * CreatorAccountsPanel — a community coach manages a student's accounts.
 *
 * Owner, 2026-11-03: "connecting accounts via username instead of connecting
 * via oatuh". A coach adds an Instagram, TikTok or YouTube account by its
 * username. That account is TRACKING ONLY: Ripple reads its public posts and
 * views, and it can never post. Posting needs the student's own login, so the
 * panel says so, and a "Tracking only" chip marks every such row.
 *
 *   each live account   platform, @handle, "Tracking only", its UGC deal
 *                       (any of the student's coach-editable deals, or none),
 *                       Remove for a tracking-only account (a soft disconnect;
 *                       a logged-in account is the student's to disconnect)
 *   Add by username     platform, username or profile link (checked here with
 *                       the server's own normalizeHandle), optional UGC deal
 *
 * Writes: /api/org/members/[creatorId]/accounts[/accountId] (contract K3).
 * A refusal stays on screen as the server wrote it; the "couldn't find @x"
 * warning sits on the row it is about. Every write calls `onChanged` so the
 * page refetches.
 */
import { useId, useState } from "react";
import { SlideoutPanel } from "@/components/ui/SlideoutPanel";
import { SelectField } from "@/components/ui/SelectField";
import { Button } from "@/components/ui/Button";
import { PlatformMark } from "@/components/org/CreatorPostSlideout";
import { formatHandle, platformDisplayName } from "@/lib/platform-display";
import { normalizeHandle, TRACKABLE_HANDLE_PLATFORMS } from "@/lib/connected-account/handle-format";
import { coachRequest, coachUrls, type StudentAccount } from "@/components/org/coach-api";
import { FIELD_LABEL } from "@/components/org/CoachDealSheets";

export const TRACKING_HELP = "Tracks posts and views. To post from Ripple, the student logs in to this account.";
/** The chip's hover text: posting needs the account connected again, by login. */
export const TRACKING_TITLE = "Tracking only. To post from it, they connect this account again by logging in.";

/** Visible, not only a hover title: a phone has no hover. */
export const LOCKED_REASON = "On a UGC deal you can't change. Only the student can move it.";

export const TRACKING_CHIP =
  "inline-flex shrink-0 items-center rounded-full border border-themed px-1.5 py-px text-[11px] font-medium leading-4 text-themed-muted";

const PLATFORM_OPTIONS = TRACKABLE_HANDLE_PLATFORMS.map((p) => ({ value: p, label: platformDisplayName(p) }));

export interface CreatorAccountsPanelProps {
  creatorId: string;
  open: boolean;
  onClose: () => void;
  accounts: readonly StudentAccount[];
  /** The deals the coach may assign an account to. */
  editableDeals: readonly { id: string; name: string }[];
  /** Every deal name the page knows, to name an assignment the coach can't change. */
  dealNames: ReadonlyMap<string, string>;
  /**
   * The student's archived personal deals. An account left on one is not
   * locked: the coach may move it off (the server's rule), never onto one.
   */
  archivedDeals?: readonly { id: string; name: string }[];
  onChanged: () => void;
}

type Notice = { tone: "danger" | "warning"; text: string } | null;

export function CreatorAccountsPanel({
  creatorId,
  open,
  onClose,
  accounts,
  editableDeals,
  dealNames,
  archivedDeals = [],
  onChanged,
}: CreatorAccountsPanelProps) {
  // Local rows answer a write at once; a refetched payload replaces them.
  const [rows, setRows] = useState<readonly StudentAccount[]>(accounts);
  const [seen, setSeen] = useState(accounts);
  if (accounts !== seen) {
    setSeen(accounts);
    setRows(accounts);
  }
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null);
  // "We couldn't find @x": shown on the row it is about, not under the form.
  const [rowWarning, setRowWarning] = useState<{ id: string; text: string } | null>(null);

  const assign = async (row: StudentAccount, campaignId: string | null) => {
    setBusy(row.id);
    setRowError(null);
    setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, campaignId } : r)));
    const res = await coachRequest<{ account?: StudentAccount }>(
      coachUrls.account(creatorId, row.id),
      "PATCH",
      { campaignId },
      "Could not change this account's UGC deal.",
    );
    setBusy(null);
    if (res.ok) {
      const account = res.body.account;
      if (account) setRows((rs) => rs.map((r) => (r.id === row.id ? account : r)));
      onChanged();
      return;
    }
    setRows((rs) => rs.map((r) => (r.id === row.id ? row : r)));
    setRowError({ id: row.id, text: res.error });
  };

  const remove = async (row: StudentAccount) => {
    setBusy(row.id);
    setRowError(null);
    const res = await coachRequest(coachUrls.account(creatorId, row.id), "DELETE", undefined, "Could not remove this account.");
    setBusy(null);
    setConfirmId(null);
    if (res.ok) {
      setRows((rs) => rs.filter((r) => r.id !== row.id));
      onChanged();
      return;
    }
    setRowError({ id: row.id, text: res.error });
  };

  return (
    <SlideoutPanel open={open} onClose={onClose} title="Accounts" width="max-w-xl">
      <div className="space-y-6" data-testid="accounts-panel">
        {rows.length === 0 ? (
          <p className="text-body-sm text-themed-muted">No accounts yet.</p>
        ) : (
          <ul className="-my-3 divide-y divide-[var(--glass-border)]" aria-label="Their accounts">
            {rows.map((row) => (
              <AccountRow
                key={row.id}
                row={row}
                editableDeals={editableDeals}
                dealNames={dealNames}
                archivedDeals={archivedDeals}
                busy={busy === row.id}
                confirming={confirmId === row.id}
                error={rowError?.id === row.id ? rowError.text : null}
                warning={rowWarning?.id === row.id ? rowWarning.text : null}
                onAssign={(id) => void assign(row, id)}
                onAskRemove={() => setConfirmId(row.id)}
                onCancelRemove={() => setConfirmId(null)}
                onRemove={() => void remove(row)}
              />
            ))}
          </ul>
        )}

        <AddByUsername
          creatorId={creatorId}
          editableDeals={editableDeals}
          onAdded={(account, warning) => {
            setRows((rs) => [...rs.filter((r) => r.id !== account.id), account]);
            setRowWarning(warning ? { id: account.id, text: warning } : null);
            onChanged();
          }}
        />
      </div>
    </SlideoutPanel>
  );
}

function AccountRow({
  row,
  editableDeals,
  dealNames,
  archivedDeals,
  busy,
  confirming,
  error,
  warning,
  onAssign,
  onAskRemove,
  onCancelRemove,
  onRemove,
}: {
  row: StudentAccount;
  editableDeals: readonly { id: string; name: string }[];
  dealNames: ReadonlyMap<string, string>;
  archivedDeals: readonly { id: string; name: string }[];
  busy: boolean;
  confirming: boolean;
  error: string | null;
  warning: string | null;
  onAssign: (campaignId: string | null) => void;
  onAskRemove: () => void;
  onCancelRemove: () => void;
  onRemove: () => void;
}) {
  const handle = formatHandle(row.username);
  const tracking = row.kind === "TRACKING";
  // On one of their archived personal deals: it may move off, never back on.
  const archived = archivedDeals.find((d) => d.id === row.campaignId) ?? null;
  // Bound to a deal the coach can't edit (a brand's): name it, never move it.
  const locked = row.campaignId !== null && !archived && !editableDeals.some((d) => d.id === row.campaignId);
  const options = locked
    ? [{ value: row.campaignId!, label: dealNames.get(row.campaignId!) ?? "Another UGC deal" }]
    : [
        { value: "", label: "No UGC deal" },
        ...(archived ? [{ value: archived.id, label: `${archived.name} (archived)` }] : []),
        ...editableDeals.map((d) => ({ value: d.id, label: d.name })),
      ];

  return (
    <li className="py-3" data-testid="student-account-row" data-kind={row.kind}>
      {/* One grid for every row, so the deal pickers line up whether or not a
          row has Remove. A phone puts the picker under the handle. */}
      <div className="grid grid-cols-[minmax(0,1fr)_4.75rem] items-center gap-x-2 gap-y-2 sm:grid-cols-[minmax(0,1fr)_11rem_4.75rem]">
        <div className="col-span-2 flex min-w-0 items-center gap-2 sm:col-span-1">
          <PlatformMark platform={row.platform} className="h-4 w-4" />
          <span className="min-w-0 truncate text-body-sm font-medium text-themed" title={handle}>
            {handle}
          </span>
          {tracking && (
            <span className={TRACKING_CHIP} title={TRACKING_TITLE}>
              Tracking only
            </span>
          )}
        </div>
        {confirming ? (
          <div className="col-span-full flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
            <span className="mr-auto min-w-0 text-body-sm text-themed-muted">
              Remove {handle}? Its posts and views stay.
            </span>
            <Button type="button" variant="ghost" size="sm" onClick={onCancelRemove}>
              Cancel
            </Button>
            <Button type="button" variant="danger" size="sm" isLoading={busy} onClick={onRemove}>
              Remove
            </Button>
          </div>
        ) : (
          <>
            <SelectField
              value={row.campaignId ?? ""}
              onValueChange={(v) => onAssign(v === "" ? null : v)}
              options={options}
              disabled={busy || locked}
              aria-label={`UGC deal for ${handle}`}
              title={locked ? "Set on a UGC deal you can't edit" : undefined}
              className="h-9 w-full min-w-0 text-body-sm"
            />
            {tracking ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onAskRemove}
                disabled={busy}
                aria-label={`Remove ${handle}`}
              >
                Remove
              </Button>
            ) : (
              <span aria-hidden />
            )}
          </>
        )}
      </div>
      {locked && !confirming && (
        <p className="mt-1.5 text-caption text-themed-muted" data-testid="account-locked-reason">
          {LOCKED_REASON}
        </p>
      )}
      {warning && (
        <p role="status" className="mt-2 text-body-sm text-[var(--color-warning)]" data-testid="account-row-warning">
          {warning}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-body-sm text-[var(--color-danger)]">
          {error}
        </p>
      )}
    </li>
  );
}

function AddByUsername({
  creatorId,
  editableDeals,
  onAdded,
}: {
  creatorId: string;
  editableDeals: readonly { id: string; name: string }[];
  onAdded: (account: StudentAccount, warning: string | null) => void;
}) {
  const ids = useId();
  const [platform, setPlatform] = useState<string>(TRACKABLE_HANDLE_PLATFORMS[0]);
  const [raw, setRaw] = useState("");
  const [touched, setTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [dealId, setDealId] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  const parsed = normalizeHandle(platform, raw);
  const invalid = !parsed.ok && (attempted || (touched && raw.trim() !== "")) ? parsed.error : null;
  // A pasted link: say which username it adds.
  const echo = parsed.ok && parsed.handle !== raw.trim().replace(/^@+/, "") ? `Adds ${formatHandle(parsed.handle)}.` : null;

  const submit = async () => {
    setAttempted(true);
    if (!parsed.ok || saving) return;
    setSaving(true);
    setNotice(null);
    const res = await coachRequest<{ account?: StudentAccount; warning?: string }>(
      coachUrls.accounts(creatorId),
      "POST",
      { platform, handle: parsed.handle, campaignId: dealId || null },
      "Could not add this account.",
    );
    setSaving(false);
    if (!res.ok || !res.body.account) {
      setNotice({ tone: "danger", text: res.ok ? "Could not add this account." : res.error });
      return;
    }
    // A "couldn't find @x" warning goes on the new row, which it is about.
    onAdded(res.body.account, typeof res.body.warning === "string" ? res.body.warning : null);
    setRaw("");
    setTouched(false);
    setAttempted(false);
  };

  return (
    <section className="rounded-xl border border-[var(--glass-border)] surface-secondary p-4" aria-labelledby={`${ids}-title`}>
      <h3 id={`${ids}-title`} className="text-body-sm font-semibold text-themed">
        Add by username
      </h3>
      <p className="mt-1 text-caption text-themed-muted">{TRACKING_HELP}</p>
      <form
        className="mt-3 space-y-3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
          <div>
            <label htmlFor={`${ids}-platform`} className={FIELD_LABEL}>
              Platform
            </label>
            <SelectField
              id={`${ids}-platform`}
              value={platform}
              onValueChange={(v) => {
                setPlatform(v);
                setNotice(null);
              }}
              options={PLATFORM_OPTIONS}
              className="h-10 w-full text-body-sm"
            />
          </div>
          <div className="min-w-0">
            <label htmlFor={`${ids}-handle`} className={FIELD_LABEL}>
              Username
            </label>
            <input
              id={`${ids}-handle`}
              value={raw}
              onChange={(e) => {
                setRaw(e.target.value);
                setNotice(null);
              }}
              onBlur={() => setTouched(true)}
              placeholder="@username or profile link"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={invalid ? true : undefined}
              aria-describedby={invalid ? `${ids}-handle-error` : undefined}
              className="glass-input h-10 w-full px-3 text-body-sm"
            />
          </div>
        </div>
        {invalid && (
          <p id={`${ids}-handle-error`} className="text-body-sm text-[var(--color-danger)]" data-testid="handle-error">
            {invalid}
          </p>
        )}
        {!invalid && echo && <p className="text-caption text-themed-muted">{echo}</p>}

        {editableDeals.length > 0 && (
          <div>
            <label htmlFor={`${ids}-deal`} className={FIELD_LABEL}>
              UGC deal (optional)
            </label>
            <SelectField
              id={`${ids}-deal`}
              value={dealId}
              onValueChange={setDealId}
              options={[{ value: "", label: "No UGC deal" }, ...editableDeals.map((d) => ({ value: d.id, label: d.name }))]}
              className="h-10 w-full text-body-sm"
            />
          </div>
        )}

        {notice && (
          <p
            role={notice.tone === "danger" ? "alert" : "status"}
            className={`text-body-sm ${notice.tone === "danger" ? "text-[var(--color-danger)]" : "text-[var(--color-warning)]"}`}
            data-testid="add-account-notice"
          >
            {notice.text}
          </p>
        )}

        <div className="flex justify-end">
          <Button type="submit" size="sm" isLoading={saving} disabled={saving || invalid !== null}>
            Add account
          </Button>
        </div>
      </form>
    </section>
  );
}
