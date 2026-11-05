"use client";

/**
 * The accounts half of a coach's deal panel (CreatorDealEditor): which of the
 * student's accounts are on this UGC deal, and linking more.
 *
 * Owner, 2026-11-04: "just have their ugc deals show up and then each ugc deal
 * when I clikck into it has their accounts or lets me link their accounts".
 *
 *   Accounts        the deal's accounts: platform, handle (its profile link),
 *                   "Tracking only" / "Reconnect", and "Remove from deal"
 *   Link an account every other live account of the student: one on no deal,
 *                   or one that moves here from another deal. One the coach
 *                   can't move (a community's program row) is shown, never
 *                   offered. Or add one by username, created straight onto
 *                   this deal. A username is TRACKING ONLY (owner, 2026-11-03:
 *                   "connecting accounts via username instead of connecting
 *                   via oatuh"): Ripple reads its public posts and views and
 *                   never posts to it, so it never goes on a brand-sponsored
 *                   deal (the server refuses it too).
 *
 * A tracking-only account on no deal can be deleted (a soft disconnect: its
 * posts and views stay). A logged-in account is the student's to disconnect.
 *
 * Writes: /api/org/members/[creatorId]/accounts[/accountId] (contract K3). A
 * refusal stays on the row as the server wrote it; the "couldn't find @x"
 * warning sits on the new row it is about. Every write calls `onChanged` so the
 * page refetches.
 */
import { forwardRef, useEffect, useId, useRef, useState } from "react";
import { Link2, Plus, UserRoundCog } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { SelectField } from "@/components/ui/SelectField";
import { Button } from "@/components/ui/Button";
import { DealSectionHeader } from "@/components/campaigns/RevenueTrackingCard";
import { PlatformMark } from "@/components/org/CreatorPostSlideout";
import {
  formatHandle,
  getPlatformProfileUrl,
  isProviderPlaceholderUsername,
  platformDisplayName,
} from "@/lib/platform-display";
import { normalizeHandle, TRACKABLE_HANDLE_PLATFORMS } from "@/lib/connected-account/handle-format";
import { coachRequest, coachUrls, type StudentAccount } from "@/components/org/coach-api";
import { FIELD_LABEL } from "@/components/org/CoachDealSheets";

export const TRACKING_HELP = "Tracks posts and views. To post from Ripple, the student logs in to this account.";
/** The chip's hover text: posting needs the account connected again, by login. */
export const TRACKING_TITLE = "Tracking only. To post from it, they connect this account again by logging in.";

/** Visible, not only a hover title: a phone has no hover. */
export const LOCKED_REASON = "On a UGC deal you can't change. Only the student can move it.";
export const TRACKING_ON_BRAND_DEAL = "Tracking-only accounts can't go on a brand-sponsored UGC deal.";

export const TRACKING_CHIP =
  "inline-flex shrink-0 items-center rounded-full border border-themed px-1.5 py-px text-[11px] font-medium leading-4 text-themed-muted";
const REAUTH_CHIP =
  "inline-flex shrink-0 items-center rounded-full bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] px-1.5 py-px text-[11px] font-medium leading-4 text-[var(--color-warning)]";

const PLATFORM_OPTIONS = TRACKABLE_HANDLE_PLATFORMS.map((p) => ({ value: p, label: platformDisplayName(p) }));

/**
 * The name an account goes by on the coach's surfaces:
 *   "@maya.chen";
 *   a Facebook Page by its name (a Page has no @handle);
 *   "TikTok account" for a Post for Me provider id (`spc_…`,
 *   isProviderPlaceholderUsername), never the id itself. When the student has
 *   2+ such accounts on one platform, each takes the id's last 4 characters
 *   ("TikTok account · 3fRx") so they never read the same, on screen or to a
 *   screen reader. `all`: every account in view.
 * ponytail: local to the coach's account surfaces; lib/platform-display's
 * formatHandle has 50+ callers that take no platform, so it stays as it is.
 */
export function accountLabel(
  platform: string,
  username: string,
  all: readonly { platform: string; username: string }[] = [],
): string {
  if (!isProviderPlaceholderUsername(username)) {
    return platform.toUpperCase() === "FACEBOOK" ? username.trim().replace(/^@+/, "") : formatHandle(username);
  }
  const base = `${platformDisplayName(platform)} account`;
  const twins = all.filter((a) => a.platform === platform && isProviderPlaceholderUsername(a.username));
  return twins.length > 1 ? `${base} · ${username.trim().slice(-4)}` : base;
}

/** A profile URL's last path segment: its handle ("@maya.daily", "maya.chen"). */
function urlHandle(url: string): string {
  const path = url.replace(/[?#].*$/, "").replace(/\/+$/, "");
  try {
    return decodeURIComponent(path.slice(path.lastIndexOf("/") + 1));
  } catch {
    return path.slice(path.lastIndexOf("/") + 1);
  }
}

/**
 * The server's profile link, else one built from a real handle; never a URL
 * whose handle is a provider id (it 404s), by the same shared predicate.
 */
export function accountProfileHref(a: { platform: string; username: string; profileUrl?: string | null }): string | null {
  if (a.profileUrl && !isProviderPlaceholderUsername(urlHandle(a.profileUrl))) return a.profileUrl;
  return getPlatformProfileUrl(a.platform, a.username);
}

/** Where an account stands against one UGC deal it could be linked to. */
export type AccountState =
  /** On no deal; `wasOn`: left on this archived deal, so on no UGC deal either. */
  | { kind: "free"; wasOn?: string }
  | { kind: "moves"; dealName: string }
  | { kind: "locked"; dealName: string | null }
  | { kind: "tracking-blocked"; dealName: string | null };

/**
 * `movable`: the deals a coach may move an account off (the server's rule:
 * every active deal but a community's program row, and the archived personal
 * ones). `sponsored`: the deal it would go on is a brand's. `archived`: the
 * archived deals. An account left on one is on no UGC deal (the line under
 * the chips counts it so), not "on" a deal it would move from.
 */
export function accountState(
  a: StudentAccount,
  sponsored: boolean,
  movable: ReadonlySet<string>,
  dealNames: ReadonlyMap<string, string> = new Map(),
  archived: ReadonlySet<string> = new Set(),
): AccountState {
  if (a.campaignId !== null && !movable.has(a.campaignId)) {
    return { kind: "locked", dealName: dealNames.get(a.campaignId) ?? null };
  }
  const wasOn = a.campaignId !== null && archived.has(a.campaignId) ? (dealNames.get(a.campaignId) ?? "a UGC deal") : null;
  if (sponsored && a.kind === "TRACKING") {
    return {
      kind: "tracking-blocked",
      dealName: a.campaignId && !wasOn ? (dealNames.get(a.campaignId) ?? "another UGC deal") : null,
    };
  }
  if (wasOn) return { kind: "free", wasOn };
  if (a.campaignId !== null) return { kind: "moves", dealName: dealNames.get(a.campaignId) ?? "another UGC deal" };
  return { kind: "free" };
}

/** The "where it is" line for an account on no UGC deal. */
export const notOnDealNote = (state: { wasOn?: string }) =>
  state.wasOn ? `Not on a UGC deal (was on ${state.wasOn}, archived)` : "Not on a UGC deal";

const lockedNote = (dealName: string | null) => (dealName ? `On ${dealName}. Only the student can move it.` : LOCKED_REASON);

export interface DealAccountsProps {
  creatorId: string;
  deal: { id: string; name: string; brandSponsored: boolean };
  /** Every live account of the student (the payload's studentAccounts). */
  accounts: readonly StudentAccount[];
  /** Deals an account may move off (see {@link accountState}). */
  movableDealIds: ReadonlySet<string>;
  /** The student's archived deals: an account left on one is on no UGC deal. */
  archivedDealIds?: ReadonlySet<string>;
  /** Every deal name the page knows, to say where an account is now. */
  dealNames: ReadonlyMap<string, string>;
  onChanged: () => void;
}

type RowNote = { id: string; tone: "danger" | "warning"; text: string } | null;

/** The "Accounts" and "Link an account" cards. The ref is the Link card, for "link an account" flows that open on it. */
export const DealAccounts = forwardRef<HTMLDivElement, DealAccountsProps>(function DealAccounts(
  { creatorId, deal, accounts, movableDealIds, archivedDealIds, dealNames, onChanged },
  linkRef,
) {
  // Local rows answer a write at once; a refetched payload replaces them.
  const [rows, setRows] = useState<readonly StudentAccount[]>(accounts);
  const [seen, setSeen] = useState(accounts);
  if (accounts !== seen) {
    setSeen(accounts);
    setRows(accounts);
  }
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<RowNote>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // An added account lands in "Accounts", above the form: bring it into view.
  const [added, setAdded] = useState<string | null>(null);
  const accountsRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!added) return;
    accountsRef.current
      ?.querySelector<HTMLElement>(`[data-account-id="${CSS.escape(added)}"]`)
      ?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [added]);

  const onDeal = rows.filter((r) => r.campaignId === deal.id);
  // Linkable first, then the ones that move here, then the ones that can't.
  const order = { free: 0, moves: 1, "tracking-blocked": 2, locked: 3 } as const;
  const others = rows
    .filter((r) => r.campaignId !== deal.id)
    .map((r) => ({ row: r, state: accountState(r, deal.brandSponsored, movableDealIds, dealNames, archivedDealIds) }))
    .sort((a, b) => order[a.state.kind] - order[b.state.kind]);

  const move = async (row: StudentAccount, campaignId: string | null) => {
    setBusy(row.id);
    setNote(null);
    setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, campaignId } : r)));
    const res = await coachRequest<{ account?: StudentAccount }>(
      coachUrls.account(creatorId, row.id),
      "PATCH",
      { campaignId },
      campaignId ? "Could not link this account." : "Could not remove this account from the UGC deal.",
    );
    setBusy(null);
    if (res.ok) {
      onChanged();
      return;
    }
    setRows((rs) => rs.map((r) => (r.id === row.id ? row : r)));
    setNote({ id: row.id, tone: "danger", text: res.error });
  };

  const remove = async (row: StudentAccount) => {
    setBusy(row.id);
    setNote(null);
    const res = await coachRequest(coachUrls.account(creatorId, row.id), "DELETE", undefined, "Could not delete this account.");
    setBusy(null);
    setConfirmDelete(null);
    if (res.ok) {
      setRows((rs) => rs.filter((r) => r.id !== row.id));
      onChanged();
      return;
    }
    setNote({ id: row.id, tone: "danger", text: res.error });
  };

  const noteFor = (id: string) => (note?.id === id ? note : null);
  const labelOf = (r: StudentAccount) => accountLabel(r.platform, r.username, rows);

  return (
    <>
      <Card className="p-5" data-testid="deal-accounts">
        <DealSectionHeader icon={<UserRoundCog className="h-4 w-4" />} title="Accounts" />
        {onDeal.length === 0 ? (
          <p className="mt-3 text-body-sm text-themed-muted" data-testid="deal-accounts-empty">
            No accounts on this UGC deal yet. Link one below.
          </p>
        ) : (
          <ul ref={accountsRef} className="-mb-2 mt-2 divide-y divide-[var(--glass-border)]" aria-label={`Accounts on ${deal.name}`}>
            {onDeal.map((row) => (
              <AccountRow key={row.id} row={row} label={labelOf(row)} note={noteFor(row.id)} testId="deal-account-row">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  isLoading={busy === row.id}
                  disabled={busy !== null}
                  onClick={() => void move(row, null)}
                  aria-label={`Remove ${labelOf(row)} from this UGC deal`}
                >
                  {/* A phone keeps the handle whole: the short word, the same action. */}
                  <span className="sm:hidden">Remove</span>
                  <span className="hidden sm:inline">Remove from deal</span>
                </Button>
              </AccountRow>
            ))}
          </ul>
        )}
      </Card>

      <Card className="scroll-mt-4 p-5" data-testid="deal-link" ref={linkRef}>
        <DealSectionHeader icon={<Link2 className="h-4 w-4" />} title="Link an account" />
        {deal.brandSponsored && (
          <p className="mt-3 text-body-sm text-themed-muted" data-testid="tracking-blocked-note">
            {TRACKING_ON_BRAND_DEAL}
          </p>
        )}
        {others.length === 0 ? (
          <p className="mt-3 text-body-sm text-themed-muted">Every one of their accounts is on this UGC deal.</p>
        ) : (
          <ul className="mt-2 divide-y divide-[var(--glass-border)]" aria-label="Their other accounts">
            {others.map(({ row, state }) => {
              const disabled = state.kind === "locked" || state.kind === "tracking-blocked";
              const label = labelOf(row);
              const where =
                state.kind === "locked"
                  ? lockedNote(state.dealName)
                  : state.kind === "moves"
                    ? `Moves from ${state.dealName}`
                    : state.kind === "tracking-blocked" && state.dealName
                      ? `On ${state.dealName}`
                      : notOnDealNote(state.kind === "free" ? state : {});
              const deletable = row.kind === "TRACKING" && row.campaignId === null;
              const confirming = confirmDelete === row.id;
              return (
                <AccountRow
                  key={row.id}
                  row={row}
                  label={label}
                  where={confirming ? `Delete ${label}? Its posts and views stay.` : where}
                  dim={disabled}
                  note={noteFor(row.id)}
                  testId="link-account-row"
                  state={state.kind}
                >
                  {confirming ? (
                    <span className="flex items-center gap-1">
                      <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDelete(null)}>
                        Cancel
                      </Button>
                      <Button type="button" variant="danger" size="sm" isLoading={busy === row.id} onClick={() => void remove(row)}>
                        Delete
                      </Button>
                    </span>
                  ) : disabled ? null : (
                    <span className="flex items-center gap-1">
                      {deletable && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={busy !== null}
                          onClick={() => setConfirmDelete(row.id)}
                          aria-label={`Delete ${label}`}
                        >
                          Delete
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        isLoading={busy === row.id}
                        disabled={busy !== null}
                        onClick={() => void move(row, deal.id)}
                        aria-label={`Link ${label}`}
                      >
                        Link
                      </Button>
                    </span>
                  )}
                </AccountRow>
              );
            })}
          </ul>
        )}

        {/* Username adds are tracking only: none on a brand's deal (the note above says why). */}
        {!deal.brandSponsored && (
          <div className={`mt-4 ${adding ? "" : "border-t border-themed pt-4"}`}>
            {adding ? (
              <AddByUsername
                creatorId={creatorId}
                dealId={deal.id}
                onCancel={() => setAdding(false)}
                onAdded={(account, warning) => {
                  setRows((rs) => [...rs.filter((r) => r.id !== account.id), account]);
                  setNote(warning ? { id: account.id, tone: "warning", text: warning } : null);
                  setAdding(false);
                  setAdded(account.id);
                  onChanged();
                }}
              />
            ) : (
              <Button type="button" variant="secondary" size="sm" onClick={() => setAdding(true)} data-testid="add-by-username">
                <Plus className="mr-1.5 h-4 w-4" aria-hidden />
                Add by username
              </Button>
            )}
          </div>
        )}
      </Card>
    </>
  );
});

/** One account: glyph, handle (its profile link), marks, where it is, and the row's action. */
function AccountRow({
  row,
  label,
  where,
  dim = false,
  note,
  testId,
  state,
  children,
}: {
  row: StudentAccount;
  label: string;
  where?: string;
  dim?: boolean;
  note: RowNote;
  testId: string;
  state?: string;
  children: React.ReactNode;
}) {
  const href = accountProfileHref(row);
  return (
    <li className="py-2.5" data-testid={testId} data-kind={row.kind} data-state={state} data-account-id={row.id}>
      <div className="flex min-h-9 items-center gap-3">
        <div className={`flex min-w-0 flex-1 items-start gap-2 ${dim ? "opacity-60" : ""}`}>
          {/* 2px down: centred on the handle's 20px line. */}
          <PlatformMark platform={row.platform} className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0 flex-1">
            {/* The handle keeps its width; the marks wrap under it, on its edge, when the row is narrow. */}
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              {href ? (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`Open ${label} on ${platformDisplayName(row.platform)}`}
                  className="max-w-full truncate rounded-control text-body-sm font-medium text-themed underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {label}
                </a>
              ) : (
                <span className="max-w-full truncate text-body-sm font-medium text-themed" title={label}>
                  {label}
                </span>
              )}
              {row.kind === "TRACKING" && (
                <span className={TRACKING_CHIP} title={TRACKING_TITLE}>
                  Tracking only
                </span>
              )}
              {row.needsReauth && (
                <span className={REAUTH_CHIP} title={`${label} needs reconnecting`}>
                  Reconnect
                </span>
              )}
            </div>
            {where && <p className="mt-0.5 break-words text-caption text-themed-muted">{where}</p>}
          </div>
        </div>
        <div className="shrink-0">{children}</div>
      </div>
      {note && (
        <p
          role={note.tone === "danger" ? "alert" : "status"}
          className={`mt-1.5 pl-6 text-body-sm ${note.tone === "danger" ? "text-[var(--color-danger)]" : "text-[var(--color-warning)]"}`}
          data-testid={note.tone === "danger" ? "account-row-error" : "account-row-warning"}
        >
          {note.text}
        </p>
      )}
    </li>
  );
}

function AddByUsername({
  creatorId,
  dealId,
  onCancel,
  onAdded,
}: {
  creatorId: string;
  dealId: string;
  onCancel: () => void;
  onAdded: (account: StudentAccount, warning: string | null) => void;
}) {
  const ids = useId();
  const [platform, setPlatform] = useState<string>(TRACKABLE_HANDLE_PLATFORMS[0]);
  const [raw, setRaw] = useState("");
  const [touched, setTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsed = normalizeHandle(platform, raw);
  const invalid = !parsed.ok && (attempted || (touched && raw.trim() !== "")) ? parsed.error : null;
  // A pasted link: say which username it adds.
  const echo = parsed.ok && parsed.handle !== raw.trim().replace(/^@+/, "") ? `Adds ${formatHandle(parsed.handle)}.` : null;

  const submit = async () => {
    setAttempted(true);
    if (!parsed.ok || saving) return;
    setSaving(true);
    setError(null);
    const res = await coachRequest<{ account?: StudentAccount; warning?: string }>(
      coachUrls.accounts(creatorId),
      "POST",
      { platform, handle: parsed.handle, campaignId: dealId },
      "Could not add this account.",
    );
    setSaving(false);
    if (!res.ok || !res.body.account) {
      setError(res.ok ? "Could not add this account." : res.error);
      return;
    }
    // A "couldn't find @x" warning goes on the new row, which it is about.
    onAdded(res.body.account, typeof res.body.warning === "string" ? res.body.warning : null);
  };

  return (
    <section className="rounded-xl border border-[var(--glass-border)] surface-secondary p-4" aria-labelledby={`${ids}-title`} data-testid="add-by-username-form">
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
                setError(null);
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
              autoFocus
              onChange={(e) => {
                setRaw(e.target.value);
                setError(null);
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

        {error && (
          <p role="alert" className="text-body-sm text-[var(--color-danger)]" data-testid="add-account-notice">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" size="sm" isLoading={saving} disabled={saving || invalid !== null}>
            Add account
          </Button>
        </div>
      </form>
    </section>
  );
}
