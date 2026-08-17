"use client";

/**
 * Member BLOCKS settings card (owner, 2026-08-08: *"also in the brand and
 * community settings allow managers to turn off or on what blocks students
 * see"*).
 *
 * One toggle per block on the creator-facing community view, driven by the ONE
 * shared list in lib/org/member-blocks.ts — the same module the server-side
 * filters import — so this card can only ever offer a key the filters are
 * willing to act on, and the filters can only ever act on a key this card could
 * have produced. That is the identical arrangement
 * SidebarItemsSettingsCard/hideable-nav-items.ts uses, and for the identical
 * reason.
 *
 * checked = SHOWN, the INVERSE of the stored `hiddenMemberBlocks` array — a
 * toggle starts checked unless its key is in the fetched list.
 *
 * ── HIDING IS SERVER-SIDE, NOT CSS ──────────────────────────────────────────
 * Every toggle here withholds DATA. A "payload" block's numbers are never
 * aggregated and never serialized into the member payload; the one "master"
 * block (Course) additionally 404s every member-facing course route. Nothing is
 * shipped-then-hidden, because a display:none block is a privacy setting that
 * leaks to anyone who opens devtools. The per-toggle copy says which kind each
 * one is, because a manager must know whether they are hiding a card or
 * disabling a feature.
 *
 * ── HOW THIS RELATES TO "Show community analytics to members" ───────────────
 * That coarse toggle (Member dashboard card) is unchanged and is the MASTER for
 * the five analytics blocks: with it OFF, all five are withheld no matter what
 * is set here. This card is the per-block REFINEMENT under it. Exactly the
 * master-toggle-then-list shape the repo already ships for the sidebar
 * (FeaturesSettingsCard + SidebarItemsSettingsCard), so there is one precedence
 * rule and it is the one already in the product. The banner below states it in
 * the UI rather than leaving a manager to discover it.
 *
 * ── MONEY ───────────────────────────────────────────────────────────────────
 * There is no toggle here whose ON state can surface money to a member, and
 * there never may be: the member payload carries no earnings field, the
 * aggregation reads no money column, and a guard test bans money terms from
 * every key/label/description in the shared list.
 *
 * AuthZ mirrors the sibling cards exactly: `hiddenMemberBlocks` is OWNER-only
 * server-side on BOTH surfaces (the whole brand route via requireBrandOwner,
 * and the community route's explicit owner-only field allowlist), so both
 * mounts pass `disabled={!isOwner}`.
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { OwnerOnlyBadge, OWNER_ONLY_TITLE } from "@/components/settings/OwnerOnlyBadge";
import { LayoutGrid, Save } from "lucide-react";
import {
  MEMBER_BLOCKS,
  MEMBER_BLOCK_KEYS,
  type MemberBlockKey,
} from "@/lib/org/member-blocks";

interface MemberBlocksShape {
  hiddenMemberBlocks?: unknown;
}

/** Allowlist an arbitrary fetched value down to known block keys. */
function normalizeHidden(raw: unknown): Set<MemberBlockKey> {
  if (!Array.isArray(raw)) return new Set();
  const out = new Set<MemberBlockKey>();
  for (const value of raw) {
    if (typeof value === "string" && MEMBER_BLOCK_KEYS.has(value as MemberBlockKey)) {
      out.add(value as MemberBlockKey);
    }
  }
  return out;
}

/**
 * @param endpoint  The org settings endpoint (/api/brand/settings for a brand,
 *                  /api/community/settings for a community).
 * @param inert     Render the explanatory note for an org kind that has no
 *                  member-facing view yet (BRAND — a creator reaches a brand
 *                  only through a CAMPAIGN, which has its own boards). The
 *                  toggles still save; they simply have nothing to act on until
 *                  such a surface exists. Said out loud rather than shipping a
 *                  card that silently controls nothing.
 * @param disabled  Render read-only-in-effect (owner-only affordance).
 */
export function MemberBlocksSettingsCard({
  endpoint,
  inert = false,
  disabled = false,
  embedded = false,
}: {
  endpoint: string;
  inert?: boolean;
  disabled?: boolean;
  embedded?: boolean;
}) {
  const toast = useToast();
  const [hidden, setHidden] = useState<Set<MemberBlockKey>>(new Set());
  const [analyticsMasterOff, setAnalyticsMasterOff] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(endpoint)
      .then((r) => (r.ok ? safeJson<MemberBlocksShape & { showMemberCommunityAnalytics?: boolean }>(r) : null))
      .then((raw) => {
        if (cancelled || !raw) return;
        setHidden(normalizeHidden(raw.hiddenMemberBlocks));
        setAnalyticsMasterOff(raw.showMemberCommunityAnalytics === false);
      })
      .catch(() => {
        /* leave defaults (nothing hidden); the parent surfaces load errors
           for its own fields */
      });
    return () => {
      cancelled = true;
    };
  }, [endpoint]);

  const handleSave = async () => {
    if (disabled) return; // defense in depth — the Save button is also disabled below.
    setIsSaving(true);
    try {
      const res = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hiddenMemberBlocks: Array.from(hidden) }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to save",
        );
      }
      const raw = (await res.json()) as MemberBlocksShape;
      setHidden(normalizeHidden(raw.hiddenMemberBlocks));
      toast.success("Member blocks saved");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to save member blocks";
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  const body = (
      <div className="space-y-3">
        <p className="-mt-2 text-xs text-themed-dim">
          Choose which blocks your team members see on the community page. Everything
          you switch off is withheld on the server, so the data never reaches
          their browser. It is not just hidden from view. A member always keeps
          their own standing line unless you switch that card off.
        </p>

        {inert && (
          <p
            data-testid="member-blocks-inert-note"
            className="rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-xs text-themed-muted"
          >
            Your creators reach you through a campaign, which has its own
            leaderboard. There is no member view into a brand yet. These
            settings save, but they take effect only on a community.
          </p>
        )}

        {analyticsMasterOff && (
          <p
            data-testid="member-blocks-master-off-note"
            className="rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-xs text-themed-muted"
          >
            Community analytics are switched off for team members under Member
            dashboard, so the analytics blocks below stay hidden whatever you set
            here. Turn that back on to control them one at a time.
          </p>
        )}

        <div
          data-testid="settings-toggle-grid"
          className="grid grid-cols-1 gap-2"
        >
        {MEMBER_BLOCKS.map((block) =>
          block.surfaces && !block.surfaces.includes("member") ? null : (
          <Toggle
            key={block.key}
            checked={!hidden.has(block.key)}
            onChange={(next) =>
              setHidden((prev) => {
                const nextSet = new Set(prev);
                if (next) nextSet.delete(block.key);
                else nextSet.add(block.key);
                return nextSet;
              })
            }
            disabled={disabled}
            tone="blue"
            size="sm"
            className="min-h-11 min-w-0 rounded-lg border border-themed px-2.5 py-1.5 !mx-0"
            testId={`member-block-${block.key}-toggle`}
            label={block.label}
            description={block.description}
          />
          ),
        )}
        </div>

        <div className="flex justify-end border-t border-themed pt-3">
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            isLoading={isSaving}
            disabled={disabled}
            title={disabled ? OWNER_ONLY_TITLE : undefined}
          >
            <Save className="h-4 w-4 mr-1.5" />
            Save member blocks
          </Button>
        </div>
      </div>
  );

  if (embedded) return body;

  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center gap-2.5 border-b border-themed pb-3">
        <LayoutGrid className="h-5 w-5 text-[var(--color-primary)]" />
        <h2 className="text-base font-semibold text-themed">Member blocks</h2>
        {disabled && <OwnerOnlyBadge className="ml-auto" />}
      </div>
      {body}
    </Card>
  );
}
