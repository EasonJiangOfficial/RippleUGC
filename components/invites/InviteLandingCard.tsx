"use client";

import Link from "next/link";
import { AlertCircle, DollarSign, LogIn, Sparkles, UserPlus } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { readableForeground } from "@/lib/brand-theme";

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
  authStatus: "authenticated" | "loading" | "unauthenticated";
  isBrand: boolean;
  primaryLabel: string;
  primaryLoading: boolean;
  onPrimaryAction: () => void;
  loginHref: string;
  registerHref: string;
  registerLabel: string;
  footer?: React.ReactNode;
}

export function InviteLandingCard({
  brand,
  campaign,
  authStatus,
  isBrand,
  primaryLabel,
  primaryLoading,
  onPrimaryAction,
  loginHref,
  registerHref,
  registerLabel,
  footer,
}: InviteLandingCardProps) {
  const primaryColor = brand.brandColors?.primary ?? "#7c3aed";
  // Raw hex driving hardcoded `text-white` glyphs/CTAs below is unreadable
  // on light brand colors — compute the readable foreground per the shared
  // WCAG rule instead. When no brand color is set, primaryColor falls back
  // to the fixed violet default, whose readable foreground is white — so
  // the "no brand color" appearance is unchanged.
  const primaryTextColor = readableForeground(primaryColor);

  return (
    <GlassCard variant="glass" className="text-center">
      {brand.brandLogo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={brand.brandLogo}
          alt={brand.brandName}
          className="max-h-24 max-w-[240px] w-auto h-auto object-contain mx-auto mb-4"
        />
      ) : (
        <div
          className="w-20 h-20 rounded-2xl mx-auto mb-4 flex items-center justify-center text-3xl font-bold"
          style={{ background: primaryColor, color: primaryTextColor }}
        >
          {brand.brandName.charAt(0).toUpperCase()}
        </div>
      )}

      <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-themed-hover text-themed-muted text-xs font-medium mb-3">
        <Sparkles className="w-3.5 h-3.5" />
        UGC Program Invite
      </div>

      <h1 className="text-2xl font-bold tracking-tight text-themed mb-2">
        Join{" "}
        <span className="font-display italic" style={{ color: primaryColor }}>
          {brand.brandName}
        </span>
      </h1>
      <p className="text-themed-muted mb-6">
        {brand.brandName} invited you to create UGC for their brand on
        RippleUGC.
      </p>

      {campaign.paymentPerVideo && campaign.paymentPerVideo > 0 && (
        <div className="surface-card p-4 mb-6 text-left rounded-xl">
          <div className="flex items-center gap-2 text-themed">
            <DollarSign className="w-5 h-5" style={{ color: primaryColor }} />
            <span className="font-semibold">
              ${campaign.paymentPerVideo.toFixed(2)} per approved video
            </span>
          </div>
          <p className="text-xs text-themed-dim mt-1">
            Plus view-based bonuses if applicable.
          </p>
        </div>
      )}

      {authStatus === "authenticated" && !isBrand && (
        <Button
          onClick={onPrimaryAction}
          isLoading={primaryLoading}
          className="w-full"
          style={{ background: primaryColor, color: primaryTextColor }}
        >
          {primaryLabel}
        </Button>
      )}

      {authStatus === "authenticated" && isBrand && (
        <div className="surface-card p-4 rounded-xl text-left">
          <div className="flex items-start gap-2">
            <AlertCircle className="w-5 h-5 text-[var(--color-warning)] flex-shrink-0 mt-0.5" />
            <div>
              <p className="text-themed font-medium text-sm">
                Brand account detected
              </p>
              <p className="text-themed-muted text-xs mt-1">
                You can&apos;t join a program from a brand account. Log out and
                sign in with a creator account.
              </p>
            </div>
          </div>
        </div>
      )}

      {authStatus === "unauthenticated" && (
        <div className="space-y-3">
          <Link href={loginHref} className="block">
            <Button variant="secondary" className="w-full">
              <LogIn className="w-4 h-4 mr-2" />
              Log in to join
            </Button>
          </Link>
          <Link href={registerHref} className="block">
            <Button
              className="w-full"
              style={{ background: primaryColor, color: primaryTextColor }}
            >
              <UserPlus className="w-4 h-4 mr-2" />
              {registerLabel}
            </Button>
          </Link>
        </div>
      )}

      {footer}
    </GlassCard>
  );
}
