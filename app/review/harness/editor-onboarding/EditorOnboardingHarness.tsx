"use client";

/**
 * Visual-verification harness for the EDITOR ONBOARDING ROADMAP.
 *
 * Fixture only. Every case is built by the SHIPPED pure builder
 * (`buildEditorOnboardingRoadmap`) from a frozen signals bag, and rendered by
 * the SHIPPED `EditorOnboardingView` over a stubbed `window.fetch` — so the
 * whole real path (mount → GET /api/editor/onboarding → render) is exercised
 * and there is nothing here that can drift from production.
 *
 * ⚠️ `discord-indeterminate` IS MANDATORY, NOT DECORATION. It is the only way
 * to SEE that the four-valued Discord verdict does NOT block: `roadmap.complete`
 * is what `claimEditRequest` refuses on, so if that escape valve ever regresses,
 * one rate limit on our bot token locks every editor out of every job and out
 * of pay. See lib/editor/onboarding-roadmap-shared.ts's docblock.
 *
 * The fetch stub is installed in a `useState` initialiser rather than an effect,
 * because an effect runs AFTER the child's mount effect — the same reasoning
 * (and the same shape) as e2e/visual/harness-components/EditorMarketplaceStates.tsx.
 */
import React, { useState } from "react";
import { EditorOnboardingView } from "@/components/editor/EditorOnboardingView";
import {
  buildEditorOnboardingRoadmap,
  type EditorDiscordRequirement,
  type EditorOnboardingDiscordGate,
  type EditorOnboardingRoadmap,
} from "@/lib/editor/onboarding-roadmap-shared";

/** Frozen. Nothing in this file reads the wall clock. */
const NOW = "2026-08-27T12:00:00.000Z";

const MET: EditorOnboardingDiscordGate = {
  allowed: true,
  reason: "member",
  message: "You're in the Ripple Discord.",
  joinUrl: "https://discord.gg/harness",
  actionLabel: "Open Discord",
  userActionable: false,
};

const NOT_LINKED: EditorOnboardingDiscordGate = {
  allowed: false,
  reason: "not_linked",
  message:
    "Connect your Discord account so we can check you're in the Ripple server.",
  joinUrl: "https://discord.gg/harness",
  actionLabel: "Connect Discord",
  userActionable: true,
};

const NOT_IN_GUILD: EditorOnboardingDiscordGate = {
  allowed: false,
  reason: "not_in_guild",
  message:
    "Join the Ripple Discord — we open your private channel once you're in.",
  joinUrl: "https://discord.gg/harness",
  actionLabel: "Join the Discord",
  userActionable: true,
};

/** ⚠️ OUR outage, not the editor's. Must render OPTIONAL and must not block. */
const RATE_LIMITED: EditorOnboardingDiscordGate = {
  allowed: false,
  reason: "rate_limited",
  message:
    "We couldn't check your Discord membership just now. That's on us, not you.",
  joinUrl: "https://discord.gg/harness",
  actionLabel: "Try again",
  userActionable: false,
};

/**
 * ⚠️ OUR CONFIGURATION, not the editor's doing, and not "no requirement".
 * Until 2026-08-29 this state SKIPPED the step and waived the payout rule for
 * every editor. It is `indeterminate` now: shown, unenforced, honest.
 */
const NOT_CONFIGURED: EditorOnboardingDiscordGate = {
  allowed: false,
  reason: "not_configured",
  message:
    "Withdrawals are temporarily unavailable: the Discord check isn't set up " +
    "on our side yet. Nothing you did, your balance is untouched, and we're on it.",
  joinUrl: "https://discord.gg/harness",
  actionLabel: "Join the Discord",
  userActionable: false,
};

interface HarnessCase {
  id: string;
  label: string;
  roadmap: EditorOnboardingRoadmap;
  payout: { hasDestination: boolean; paypalEmailMasked: string | null };
}

function build(
  discord: EditorOnboardingDiscordGate,
  discordRequirement: EditorDiscordRequirement,
  opts: { hasDestination: boolean; hasTaxForm: boolean },
): EditorOnboardingRoadmap {
  return buildEditorOnboardingRoadmap({
    discord,
    discordRequirement,
    hasDestination: opts.hasDestination,
    paypalEmailMasked: opts.hasDestination ? "ed****@example.com" : null,
    usPerson: opts.hasTaxForm ? true : null,
    hasTaxForm: opts.hasTaxForm,
    taxSatisfied: opts.hasTaxForm,
  });
}

const CASES: HarnessCase[] = [
  {
    id: "fresh",
    label: "Fresh editor — nothing done yet",
    roadmap: build(NOT_LINKED, "unmet", {
      hasDestination: false,
      hasTaxForm: false,
    }),
    payout: { hasDestination: false, paypalEmailMasked: null },
  },
  {
    id: "discord-unmet",
    label: "Linked, but not in the server — a real answer about THEM, blocks",
    roadmap: build(NOT_IN_GUILD, "unmet", {
      hasDestination: true,
      hasTaxForm: true,
    }),
    payout: { hasDestination: true, paypalEmailMasked: "ed****@example.com" },
  },
  {
    id: "discord-indeterminate",
    label:
      "Discord INDETERMINATE (our bot, rate limited) — shown, honest, NOT blocking",
    roadmap: build(RATE_LIMITED, "indeterminate", {
      hasDestination: true,
      hasTaxForm: true,
    }),
    payout: { hasDestination: true, paypalEmailMasked: "ed****@example.com" },
  },
  {
    id: "discord-not-configured",
    label:
      "Discord UNCONFIGURED (our env, not their doing) — shown, honest, NOT blocking work; the withdrawal IS refused",
    roadmap: build(NOT_CONFIGURED, "indeterminate", {
      hasDestination: true,
      hasTaxForm: true,
    }),
    payout: { hasDestination: true, paypalEmailMasked: "ed****@example.com" },
  },
  {
    id: "paypal-missing",
    label: "In the Discord, no payout destination yet",
    roadmap: build(MET, "met", { hasDestination: false, hasTaxForm: false }),
    payout: { hasDestination: false, paypalEmailMasked: null },
  },
  {
    id: "complete",
    label: "Everything done — can claim jobs",
    roadmap: build(MET, "met", { hasDestination: true, hasTaxForm: true }),
    payout: { hasDestination: true, paypalEmailMasked: "ed****@example.com" },
  },
];

function installFetchStub(kase: HarnessCase): void {
  // The initialiser also runs during SSR, where there is no `window` and no
  // fetch to intercept.
  if (typeof window === "undefined") return;

  const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });

  window.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/editor/onboarding")) {
      return json({ ...kase.roadmap, acknowledged: true });
    }
    if (url.includes("/api/editor/withdrawals")) {
      return json(kase.payout);
    }
    if (url.includes("/api/editor/tax-form")) {
      // The WHOLE `EditorTaxFormStatusDto`. A partial one crashes the shipped
      // card on `allowedFormTypes.length` — which is the point of rendering the
      // real component here rather than a harness copy of it.
      const filed = kase.roadmap.hasTaxForm;
      return json({
        usPerson: kase.roadmap.usPerson,
        requiredFormType: filed ? "W9" : null,
        allowedFormTypes: ["W9", "W8BEN"],
        forms: [
          {
            formType: "W9",
            label: "W-9",
            blankFormUrl: "https://example.test/w9.pdf",
            instructionsUrl: "https://example.test/w9-instructions",
            aboutUrl: "https://example.test/about-w9",
            who: "US persons",
          },
          {
            formType: "W8BEN",
            label: "W-8BEN",
            blankFormUrl: "https://example.test/w8ben.pdf",
            instructionsUrl: "https://example.test/w8ben-instructions",
            aboutUrl: "https://example.test/about-w8ben",
            who: "Everyone else",
          },
        ],
        onFile: filed,
        filedFormType: filed ? "W9" : null,
        filedLabel: filed ? "W-9" : null,
        filedAt: filed ? NOW : null,
        satisfied: filed,
        filedFormMismatch: false,
        maxBytes: 5 * 1024 * 1024,
      });
    }
    return Promise.reject(new Error(`[harness] unstubbed fetch: ${url}`));
  }) as typeof window.fetch;
}

/**
 * ⚠️ RE-SUBSTITUTE THE SHADCN ALIASES WHEN `.dark` IS ON A NESTED ELEMENT.
 *
 * `app/globals.css` declares `--card: var(--surface)` (and friends) on `:root`.
 * A custom property's `var()` is substituted WHERE IT IS DECLARED, not where it
 * is used, so `--card` is baked to the LIGHT `--surface` at `:root` and simply
 * INHERITS that value into a nested `.dark` subtree — every `<Card>` renders
 * white on the dark ground. In the real app `.dark` sits on `<html>` (= the
 * same element as the declaration), so production is unaffected; only a harness
 * that scopes the class to a `<div>` sees it. Re-declaring the aliases HERE
 * re-substitutes them against the dark `--surface` on the same element.
 *
 * (The comment at the top of globals.css's alias block asserts the opposite.
 * It is wrong about the mechanism; it is right about the outcome, but only
 * because `.dark` lands on the root in production.)
 */
const DARK_SHADCN_ALIASES = {
  "--card": "var(--surface)",
  "--card-foreground": "var(--foreground)",
  "--popover": "var(--surface)",
  "--popover-foreground": "var(--foreground)",
  "--secondary": "var(--surface-secondary)",
  "--secondary-foreground": "var(--foreground)",
  "--muted": "var(--surface-secondary)",
  "--muted-foreground": "var(--glass-text-muted)",
  "--accent": "var(--surface-hover)",
  "--accent-foreground": "var(--foreground)",
  "--border": "var(--glass-border)",
  "--input": "var(--input-border)",
} as React.CSSProperties;

function CaseFrame({ kase }: { kase: HarnessCase }) {
  useState(() => {
    installFetchStub(kase);
    return null;
  });
  return (
    <section className="space-y-3" data-testid={`harness-case-${kase.id}`}>
      <p className="font-mono text-micro uppercase text-themed-muted">
        {kase.label}
      </p>
      <EditorOnboardingView />
    </section>
  );
}

export function EditorOnboardingHarness({
  only,
  dark,
}: {
  only?: string;
  dark?: boolean;
}) {
  // One case per capture: the stub is a single global `window.fetch`, so two
  // frames on one page would fight over it. Default to the mandatory one.
  const kase =
    CASES.find((c) => c.id === only) ??
    CASES.find((c) => c.id === "discord-indeterminate")!;

  return (
    <div className={dark ? "dark" : undefined} style={dark ? DARK_SHADCN_ALIASES : undefined}>
      {/* ⚠️ The `.dark` class alone flips the TOKENS but not the ground the
          page is painted on, so without an explicit `--background` fill a dark
          capture is white text on a white body. */}
      <div className="min-h-screen bg-[var(--background)]">
        <div className="mx-auto w-full max-w-2xl space-y-6 px-4 py-10">
          <nav className="flex flex-wrap gap-2">
            {CASES.map((c) => (
              <a
                key={c.id}
                href={`/review/harness/editor-onboarding?case=${c.id}${dark ? "&theme=dark" : ""}`}
                className={// No `uppercase`: __tests__/design/typography-hierarchy.test.ts refuses caps
              // on an interactive control, harness or not.
              `border border-themed px-2.5 py-1 font-mono text-micro transition-colors duration-state ease-state ${
                  c.id === kase.id
                    ? "bg-[var(--surface-hover)] text-themed"
                    : "text-themed-muted hover:text-themed"
                }`}
              >
                {c.id}
              </a>
            ))}
          </nav>
          <CaseFrame key={kase.id} kase={kase} />
        </div>
      </div>
    </div>
  );
}
