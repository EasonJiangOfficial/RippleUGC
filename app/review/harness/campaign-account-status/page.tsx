import { notFound } from "next/navigation";
import { ShieldAlert } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { AccountStatusIndicator } from "@/components/campaigns/AccountStatusIndicator";
import { reconnectBadgeLabel } from "@/lib/posts/needs-reauth";
import { formatHandle } from "@/lib/platform-display";
import { BoostedMark } from "@/components/posts/BoostedMark";
import { isPartnerRailAccount } from "@/lib/connected-account/rails";
import { BOOSTED_MANAGED_BY_RIPPLE } from "@/lib/plan/boosted-campaigns";

// This page itself only uses the PURE `reconnectBadgeLabel` helper, but
// `@/lib/posts/needs-reauth` imports `@/lib/prisma`, so the module graph pulls
// the client in. Stated explicitly rather than allowlisted, because "the import
// is pure today" is exactly the assumption a refactor breaks. Already dynamic
// (this harness 404s off-flag), so nothing is lost.
// See __tests__/no-db-at-build-time.guard.test.ts.
export const dynamic = "force-dynamic";

/**
 * Visual-verification harness — the campaign detail page's connected-account
 * badge now agrees with components/accounts/AccountsContent.tsx for the same account state.
 *
 * BEFORE this fix: app/campaigns/[id]/page.tsx showed a generic "Expired"
 * for every flagged account regardless of provider, while components/accounts/AccountsContent.tsx
 * (PR #1113) said "Needs Reconnect" for POST_FOR_ME and "Token Expired" for a
 * direct provider — the two surfaces could disagree about the very same
 * account.
 *
 * AFTER: both surfaces defer to the SAME helper, `reconnectBadgeLabel`
 * (lib/posts/needs-reauth.ts). The left column renders the REAL
 * `AccountStatusIndicator` the campaign page uses (imported, not copied —
 * cannot drift). The right column reproduces the accounts page's `Badge`
 * markup with the real `Badge` component + `reconnectBadgeLabel` + the same
 * `ShieldAlert` icon, so the two can be read side by side for the same
 * account state.
 *
 * Gated out of production builds; renders only under `next dev`. Fixture
 * data only, never a live query. See `e2e/visual/README.md`.
 */
export default function CampaignAccountStatusHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  const rows: Array<{
    label: string;
    provider: string;
    expired: boolean;
    username: string;
  }> = [
    {
      label: "POST_FOR_ME, flagged (dead refresh token / revoked permission)",
      provider: "POST_FOR_ME",
      expired: true,
      username: "creator_ig",
    },
    {
      label: "META_DIRECT, flagged (real tokenExpiresAt-based expiry)",
      provider: "META_DIRECT",
      expired: true,
      username: "creator_fb",
    },
    {
      label: "YOUTUBE_DIRECT, flagged (real tokenExpiresAt-based expiry)",
      provider: "YOUTUBE_DIRECT",
      expired: true,
      username: "Creator Channel",
    },
    {
      label: "Healthy account (not expired)",
      provider: "POST_FOR_ME",
      expired: false,
      username: "creator_tt",
    },
    {
      // The partner/boosted handle. It wears the SHARED BoostedMark, the same
      // graphic the Your Accounts card shows, and never an expiry label —
      // `expired: true` here is the proof of that second half.
      label:
        "PARTNER handle, flagged (must still show the boosted mark, never an expiry)",
      provider: "PARTNER",
      expired: true,
      username: "ripple.partner.handle",
    },
  ];

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-3xl space-y-8">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: UGC deal page vs accounts page — expired-account label
          </h1>
          <p className="mt-1 text-xs text-themed/50">
            Both columns must show the identical label for the same row:
            "Needs Reconnect" for POST_FOR_ME, "Token Expired" for a direct
            provider. Never the generic "Expired".
          </p>
        </div>

        <div className="hidden sm:grid grid-cols-2 gap-4 text-xs font-semibold text-themed-dim">
          <div>UGC Deal page (app/campaigns/[id]/page.tsx)</div>
          <div>Accounts page (components/accounts/AccountsContent.tsx)</div>
        </div>

        <div className="space-y-4">
          {rows.map((row) => (
            <section
              key={row.label}
              className="rounded-xl border border-themed p-3"
            >
              <p className="mb-2 text-xs text-themed-dim">{row.label}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <p className="mb-1 text-[10px] uppercase tracking-wide text-themed-dim sm:hidden">
                    UGC Deal page
                  </p>
                  <div className="p-3 rounded-xl surface-secondary border border-themed">
                    <AccountStatusIndicator
                      expired={row.expired}
                      provider={row.provider}
                      usernameLabel={
                        row.username.includes(" ")
                          ? row.username
                          : `${formatHandle(row.username)}`
                      }
                    />
                  </div>
                </div>
                <div>
                  <p className="mb-1 text-[10px] uppercase tracking-wide text-themed-dim sm:hidden">
                    Accounts page
                  </p>
                  <div className="p-3 rounded-xl surface-secondary border border-themed flex justify-start sm:justify-end">
                    {isPartnerRailAccount(row) ? (
                      /* The accounts card reads the SAME display predicate and
                         shows the SAME mark, so this column has to as well —
                         otherwise the comparison manufactures a disagreement
                         (a partner row rendering "Token Expired" here) that
                         the real page does not have. */
                      <BoostedMark title={BOOSTED_MANAGED_BY_RIPPLE} />
                    ) : row.expired ? (
                      <Badge variant="error" className="animate-pulse">
                        <ShieldAlert className="w-3 h-3 mr-1" />
                        {reconnectBadgeLabel(row.provider)}
                      </Badge>
                    ) : (
                      <Badge variant="success">Active</Badge>
                    )}
                  </div>
                </div>
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
