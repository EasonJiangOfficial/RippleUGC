"use client";

/**
 * Visual-measurement harness for the THREE REAL settings facet groups —
 * `CreatorSettingsSections`, `CommunitySettingsSections`,
 * `BrandSettingsSections` — imported from source rather than copied, so the
 * numbers it produces are numbers about the shipped page.
 *
 * WHY IT EXISTS. The owner has reported dead space (ragged card bottoms) on
 * /settings three times. /settings is behind auth AND behind a database, and
 * this checkout has neither: `.env.local` points at PRODUCTION and e2e's
 * `assertLocalDatabase` refuses to run against it. So the real page cannot be
 * loaded, let alone measured. A stubbed transport is the only honest rig, and
 * it is the pattern this repo already uses — see
 * `e2e/visual/harness-components/SettingsVisibilityCards.tsx`.
 *
 * ONE facet per page load (`?facet=`), one fixture shape (`?variant=`), so a
 * capture is never a composite of three layouts.
 *
 * THE STUB IS INSTALLED DURING RENDER, not in an effect: React runs a parent's
 * render body before ANY child's effect, and the child effect is exactly when
 * every card fires its mount GET. Same `useState`-initializer trick as
 * SettingsVisibilityCards.
 *
 * NOT MOUNTED HERE: `DiscordConnectionCard`. It is page-level in
 * app/settings/page.tsx (above the facet tabs, outside every facet gate), not
 * part of any facet group, and this harness measures facet card packing.
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { ThemeProvider } from "@/lib/theme-context";
import { CreatorSettingsSections } from "@/components/settings/CreatorSettingsSections";
import { CommunitySettingsSections } from "@/components/settings/CommunitySettingsSections";
import { BrandSettingsSections } from "@/components/settings/BrandSettingsSections";
import {
  settingsFacetFixture,
  SETTINGS_FACET_SESSION,
  type SettingsFacetName,
  type SettingsFacetVariant,
} from "@/e2e/visual/fixtures/settings-facets";

/** A stubbed 200 with a body every reader in this repo can parse. */
function ok(body: unknown): Response {
  const text = JSON.stringify(body);
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "application/json" }),
    text: async () => text,
    json: async () => JSON.parse(text) as unknown,
  } as unknown as Response;
}

/**
 * Answer every URL the mounted cards request. An unknown URL is LOGGED and
 * given a benign empty 200 rather than reaching the network — a real request
 * from a harness is a silent hole in the fixture, and this is how it is found.
 */
function installStubFetch(variant: SettingsFacetVariant) {
  const fx = settingsFacetFixture(variant);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    const path = url.startsWith("http") ? new URL(url).pathname + new URL(url).search : url;

    // Mutations are never exercised by a screenshot run; echo the request so a
    // stray optimistic save cannot blank a card mid-capture.
    if (init?.method && init.method !== "GET") {
      let patch: unknown = {};
      try {
        patch = init.body ? (JSON.parse(String(init.body)) as unknown) : {};
      } catch {
        patch = {};
      }
      return ok(patch);
    }

    if (path.startsWith("/api/user/profile")) return ok(fx.profile);
    if (path.startsWith("/api/accounts")) return ok(fx.accounts);
    if (path.startsWith("/api/creator/editors")) return ok(fx.editors);
    if (path.startsWith("/api/creator/payout-account")) return ok(fx.payoutAccount);
    if (path.startsWith("/api/community/settings")) return ok(fx.orgSettings);
    if (path.startsWith("/api/brand/settings")) return ok(fx.orgSettings);
    if (path.startsWith("/api/brand/campaign")) return ok(fx.campaign);
    if (path.startsWith("/api/org/member-statuses"))
      return ok({ statuses: fx.memberStatuses });
    if (path.startsWith("/api/org/tracker-phases"))
      return ok({ phases: fx.trackerPhases });

    // next-auth's own client polling — answered so it cannot 302 to /login and
    // so it is not reported as a fixture hole.
    if (path.startsWith("/api/auth/")) return ok(SETTINGS_FACET_SESSION);
    // AppLayout's admin "log in as" probe. Not a settings card, but it fires on
    // every page, so it gets an explicit "no impersonation" answer rather than
    // being reported as a fixture hole.
    if (path.startsWith("/api/admin/impersonate/status"))
      return ok({ impersonating: false, target: null });

    console.warn("[harness] unstubbed", path);
    return ok({});
  }) as typeof fetch;
}

export function SettingsFacets({
  facet,
  variant,
}: {
  facet: SettingsFacetName;
  variant: SettingsFacetVariant;
}) {
  // Runs exactly once, during THIS parent's first render — before any card
  // mounts and fires its GET.
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(variant);
    return null;
  });

  return (
    <SessionProvider
      // A stub session object, never a fetch. `refetchOnWindowFocus={false}`
      // keeps a capture deterministic.
      session={SETTINGS_FACET_SESSION as never}
      refetchInterval={0}
      refetchOnWindowFocus={false}
    >
      <ThemeProvider>
        <ToastProvider>
          {/*
            THE WIDTH CHAIN, COPIED FROM THE REAL PAGE so the measurements
            transfer 1:1:
              components/layout/AppLayout.tsx:426-433
                desktop sidebar `w-60` (240px, hidden below lg) beside a
                flex-1 <main>, then <main>'s inner box:
                  `mx-auto max-w-[1600px] px-4 sm:px-6 lg:px-10 xl:px-14
                   2xl:px-20 py-6 lg:py-8 2xl:py-10`
              app/settings/page.tsx (the settings-page container):
                  `mx-auto w-full max-w-6xl space-y-5`   (max-w-6xl = 1152px)
            At 1440 that is 1440 - 240 sidebar - 80 padding = 1120px of card
            width, which is UNDER max-w-6xl and therefore the real binding
            width. At 390 the sidebar is hidden and px-4 applies.

            WRITTEN AS PLAIN CSS, NOT TAILWIND CLASSES, ON PURPOSE.
            tailwind.config.ts `content` is ["./app/**", "./components/**"] —
            `e2e/**` is NOT scanned, so any utility used only here and nowhere
            in app/components is purged and silently does nothing. The first
            run of this harness lost its `lg:pl-60` exactly that way and
            measured a 1152px container instead of the real 1120px.
          */}
          <style>{`
            .settings-harness-main { min-height: 100vh; background: var(--background); }
            .settings-harness-pad {
              margin-inline: auto; max-width: 1600px;
              padding-inline: 16px; padding-block: 24px;
            }
            .settings-harness-page { margin-inline: auto; width: 100%; max-width: 72rem; }
            .settings-harness-page > * + * { margin-top: 1.25rem; }
            @media (min-width: 640px) { .settings-harness-pad { padding-inline: 24px; } }
            @media (min-width: 1024px) {
              .settings-harness-main { padding-left: 240px; }
              .settings-harness-pad { padding-inline: 40px; padding-block: 32px; }
            }
            @media (min-width: 1280px) { .settings-harness-pad { padding-inline: 56px; } }
            @media (min-width: 1536px) {
              .settings-harness-pad { padding-inline: 80px; padding-block: 40px; }
            }
          `}</style>
          <div className="settings-harness-main">
            <div className="settings-harness-pad">
              <div data-testid="settings-page" className="settings-harness-page">
                {facet === "creator" && <CreatorSettingsSections />}
                {facet === "community" && (
                  <CommunitySettingsSections isOwner />
                )}
                {facet === "brand" && <BrandSettingsSections isOwner />}
              </div>
            </div>
          </div>
        </ToastProvider>
      </ThemeProvider>
    </SessionProvider>
  );
}
