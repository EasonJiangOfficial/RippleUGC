"use client";

import type { ReactNode } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/shadcn/avatar";
import { AccountStatusIndicator } from "@/components/campaigns/AccountStatusIndicator";
import { AffiliationTag } from "@/components/ui/AffiliationTag";

/** One of the creator's live Facebook Pages (a GET /api/accounts row). */
export interface FacebookPageOption {
  id: string;
  username: string;
  profilePictureUrl?: string | null;
  campaignId: string | null;
  campaign?: { id: string; name: string } | null;
}

/** The deal's current Page, as the deal card already renders it. */
export interface FacebookPageCurrent {
  id: string;
  username: string;
  provider: string;
  expired: boolean;
}

/**
 * The deal page's Facebook Page picker (owner 2026-10-22: "there should be a
 * selector of which one for each ugc deal").
 *
 * One Page per deal. Every Page the creator has is listed; a Page on another
 * deal reads "On {deal}" and cannot be picked (the server refuses it too).
 * With no Page on the deal it is the "Which Page for this deal?" prompt.
 * While posts still wait to go out on the current Page the switch is locked
 * and says why — it never re-routes them.
 *
 * Renders the row exactly as before when there is nothing to choose between.
 */
export function FacebookPagePicker({
  dealId,
  pages,
  current,
  pendingCount,
  open,
  onOpenChange,
  busy = false,
  onSelect,
  action,
}: {
  dealId: string;
  pages: ReadonlyArray<FacebookPageOption>;
  current: FacebookPageCurrent | null;
  pendingCount: number;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  busy?: boolean;
  onSelect: (pageId: string) => void;
  /** The row's trailing control (unlink / reconnect). */
  action?: ReactNode;
}) {
  const options = current && !pages.some((p) => p.id === current.id)
    ? [{ id: current.id, username: current.username, campaignId: dealId }, ...pages]
    : pages;
  const others = options.filter((p) => p.id !== current?.id);
  const free = others.filter((p) => p.campaignId === null || p.campaignId === dealId);
  const blocked = current !== null && pendingCount > 0 && free.length > 0;

  if (current && others.length === 0) {
    return (
      <Row action={action}>
        <AccountStatusIndicator
          expired={current.expired}
          provider={current.provider}
          usernameLabel={current.username}
        />
      </Row>
    );
  }

  const select = (
    <Select
      value={current?.id ?? ""}
      onValueChange={(id) => {
        if (id && id !== current?.id) onSelect(id);
      }}
      open={open}
      onOpenChange={onOpenChange}
      disabled={busy || blocked}
    >
      <SelectTrigger
        aria-label="Facebook Page for this deal"
        data-testid="facebook-page-picker"
        className={
          current
            ? // Reads as the row it replaces; a locked switch dims only its chevron.
              "h-auto w-auto min-w-0 justify-start gap-1.5 border-0 bg-transparent p-0 disabled:bg-transparent disabled:opacity-100 [&:disabled>svg]:opacity-30 focus:ring-0 focus-visible:ring-1"
            : // The prompt is the question itself, so it is not placeholder-grey.
              "h-10 border-[var(--color-primary)] text-sm data-[placeholder]:text-[var(--glass-text)]"
        }
      >
        <SelectValue placeholder="Which Page for this deal?">
          {current ? (
            <AccountStatusIndicator
              expired={current.expired}
              provider={current.provider}
              usernameLabel={current.username}
            />
          ) : null}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="start" className="min-w-[16rem]">
        {options.map((p) => {
          const elsewhere = p.campaignId !== null && p.campaignId !== dealId;
          return (
            <SelectItem key={p.id} value={p.id} disabled={elsewhere}>
              <span className="flex min-w-0 items-center gap-2">
                <Avatar className="h-5 w-5">
                  {p.profilePictureUrl ? (
                    <AvatarImage src={p.profilePictureUrl} alt="" />
                  ) : null}
                  <AvatarFallback className="text-[10px]">
                    {p.username.slice(0, 1).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <span className="min-w-0 flex-1 truncate">{p.username}</span>
                {elsewhere && (
                  <span className="shrink-0 text-xs text-themed-dim">
                    On {p.campaign?.name ?? "another deal"}
                  </span>
                )}
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );

  if (!current) return select;

  return (
    <Row
      action={action}
      below={
        blocked ? (
          <AffiliationTag
            tone="warn"
            data-testid="facebook-page-switch-blocked"
            className="inline-block text-[11px] normal-case tracking-normal"
          >
            {pendingCount === 1
              ? "1 scheduled post uses this Page"
              : `${pendingCount} scheduled posts use this Page`}
          </AffiliationTag>
        ) : null
      }
    >
      {select}
    </Row>
  );
}

/** The deal card's account row: same box, same spacing as the other platforms. */
function Row({
  children,
  action,
  below,
}: {
  children: ReactNode;
  action?: ReactNode;
  below?: ReactNode;
}) {
  return (
    <div className="p-3 rounded-xl surface-secondary border border-themed space-y-2">
      <div className="flex items-center justify-between gap-2">
        {children}
        {action}
      </div>
      {below}
    </div>
  );
}
