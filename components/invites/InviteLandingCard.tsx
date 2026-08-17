"use client";

/**
 * The one invite offer card (Ripple V2.1 · Signal · Grid · Klein).
 *
 * All four public accept pages render this now — `/invite/[code]`,
 * `/invites/[token]`, `/team-invite/[token]` and `/va-invite/[token]`. The
 * latter two used to reimplement it inline (398L and 171L), which is why the
 * staff invite drifted to `text-blue-600` and the VA invite to
 * `bg-indigo-600` while this card was on the brand pigment.
 *
 * Two escape hatches carry the differences, and nothing else was needed:
 *
 *   `unauthenticatedActions` — /team-invite is the only page whose logged-out
 *      branch is a FORM (register → e-mail code → verify) rather than a pair
 *      of links, so it replaces just that branch.
 *   `registerHref = null` — /va-invite is invited by e-mail address; there is
 *      no "create an account" path, so the register CTA is omitted.
 *
 * V2.1 notes:
 *   - The eyebrow is a micro-caps mono label, not a pill. It used to be
 *     `rounded-full bg-themed-hover`, and `bg-themed-hover` is a HOVER-only
 *     utility — that background never painted at all.
 *   - The brand name in the headline is `--text`, not the raw brand hex. A
 *     light brand primary (cream, the case PR #799 and this card's own test
 *     already fixed for the CTA labels) rendered that headline word at ~1.2:1
 *     on the white card. The pigment stays where its foreground is computed:
 *     the monogram plate and the CTA fills, both via `readableForeground`.
 *   - Every brand-coloured fill carries `--accent-fill-border`. Klein is
 *     1.86:1 against the Night ground, so in the dark the border — not the
 *     fill — is what defines the shape (visual spec, Night token table).
 *   - Radius 0, hairline edges, mono for the money figure.
 */

import Link from "next/link";
import { AlertCircle, LogIn, UserPlus } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { readableForeground } from "@/lib/brand-theme";

/**
 * Used when the org has set no brand colour. Klein — the literal value of
 * `--color-primary` in Day, spelled out because `readableForeground` needs a
 * hex it can measure, not a CSS variable.
 */
const DEFAULT_BRAND_COLOR = "#002FA7";

export interface InviteLandingBrand {
  brandName: string;
  brandLogo: string | null;
  brandColors: { primary?: string; secondary?: string } | null;
}

export interface InviteLandingCampaign {
  paymentPerVideo: number | null;
}

interface InviteLandingCardProps {
  brand: InviteLandingBrand;
  campaign: InviteLandingCampaign;
  /** Micro-caps label above the headline. */
  eyebrow?: string;
  /** Sentence under the headline. */
  description?: React.ReactNode;
  authStatus: "authenticated" | "loading" | "unauthenticated";
  isBrand: boolean;
  primaryLabel: string;
  primaryLoading: boolean;
  onPrimaryAction: () => void;
  loginHref: string;
  /** Omit (or pass null) when the invite has no self-signup path. */
  registerHref?: string | null;
  registerLabel?: string;
  /** Replaces the default log-in/register block for the logged-out visitor. */
  unauthenticatedActions?: React.ReactNode;
  footer?: React.ReactNode;
  /** Shown BEFORE accept — e.g. a restricted org's outside-work cost. */
  notice?: React.ReactNode;
}

export function InviteLandingCard({
  brand,
  campaign,
  eyebrow = "UGC program invite",
  description,
  authStatus,
  isBrand,
  primaryLabel,
  primaryLoading,
  onPrimaryAction,
  loginHref,
  registerHref,
  registerLabel,
  unauthenticatedActions,
  footer,
  notice,
}: InviteLandingCardProps) {
  const primaryColor = brand.brandColors?.primary ?? DEFAULT_BRAND_COLOR;
  // Raw hex driving hardcoded `text-white` glyphs/CTAs below is unreadable
  // on light brand colors — compute the readable foreground per the shared
  // WCAG rule instead. When no brand color is set, primaryColor falls back
  // to Klein, whose readable foreground is white.
  const primaryTextColor = readableForeground(primaryColor);
  // Transparent in Day, lifted Klein in Night — the border is what gives a
  // 1.86:1 fill its shape once the room lights go out.
  const fillBorder = "var(--accent-fill-border)";
  // Coalesce before the guard: `x && x > 0 && (…)` evaluates to the NUMBER 0
  // when paymentPerVideo is exactly 0, and React renders a stray "0".
  const payPerVideo = campaign.paymentPerVideo ?? 0;

  return (
    <GlassCard variant="glass" className="text-center">
      {brand.brandLogo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={brand.brandLogo}
          alt={brand.brandName}
          className="mx-auto mb-4 h-auto max-h-24 w-auto max-w-[240px] object-contain"
        />
      ) : (
        <div
          className="mx-auto mb-4 flex h-20 w-20 items-center justify-center border font-mono text-heading-1 leading-none"
          style={{
            background: primaryColor,
            color: primaryTextColor,
            borderColor: fillBorder,
          }}
        >
          {brand.brandName.charAt(0).toUpperCase()}
        </div>
      )}

      <p className="mb-3 font-mono text-micro uppercase text-themed-muted">
        {eyebrow}
      </p>

      <h1 className="text-heading-2 text-themed">Join {brand.brandName}</h1>
      <p className="mb-6 mt-2 text-body text-themed-muted">
        {description ?? (
          <>
            {brand.brandName} invited you to create UGC for their brand on
            RippleUGC.
          </>
        )}
      </p>

      {notice ? <div className="mb-6 text-left">{notice}</div> : null}

      {payPerVideo > 0 && (
        <div className="surface-card mb-6 p-4 text-left">
          <div className="flex items-baseline justify-between gap-3">
            <span className="font-mono text-micro uppercase text-themed-muted">
              Per approved video
            </span>
            <span className="nums font-mono text-base text-themed">
              ${payPerVideo.toFixed(2)}
            </span>
          </div>
          <p className="mt-1.5 text-body-sm text-themed-dim">
            Plus view-based bonuses if applicable.
          </p>
        </div>
      )}

      {authStatus === "authenticated" && !isBrand && (
        <Button
          onClick={onPrimaryAction}
          isLoading={primaryLoading}
          className="w-full"
          style={{
            background: primaryColor,
            color: primaryTextColor,
            borderColor: fillBorder,
          }}
        >
          {primaryLabel}
        </Button>
      )}

      {authStatus === "authenticated" && isBrand && (
        <div className="surface-card p-4 text-left">
          <div className="flex items-start gap-2">
            <AlertCircle
              className="mt-0.5 h-5 w-5 flex-shrink-0 text-[var(--color-warning)]"
              aria-hidden="true"
            />
            <div>
              <p className="text-body font-medium text-themed">
                Brand account detected
              </p>
              <p className="mt-1 text-body-sm text-themed-muted">
                You can&apos;t accept this invite from a brand account. Log out
                and sign in with a creator account.
              </p>
            </div>
          </div>
        </div>
      )}

      {authStatus === "unauthenticated" &&
        (unauthenticatedActions ?? (
          <div className="space-y-3">
            <Link href={loginHref} className="block">
              <Button variant="secondary" className="w-full">
                <LogIn className="mr-2 h-4 w-4" />
                Log in to join
              </Button>
            </Link>
            {registerHref && (
              <Link href={registerHref} className="block">
                <Button
                  className="w-full"
                  style={{
                    background: primaryColor,
                    color: primaryTextColor,
                    borderColor: fillBorder,
                  }}
                >
                  <UserPlus className="mr-2 h-4 w-4" />
                  {registerLabel}
                </Button>
              </Link>
            )}
          </div>
        ))}

      {footer}
    </GlassCard>
  );
}
