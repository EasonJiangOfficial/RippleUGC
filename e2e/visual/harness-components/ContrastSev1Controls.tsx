"use client";

/**
 * Visual harness for the severity-1 contrast findings (light-mode audit,
 * `feat/ripple-v2-hyper-credits`). Every control below is a control a human
 * could not read: an invisible textarea, an invisible OFF switch, and a row of
 * destructive admin buttons whose labels wash out in Night.
 *
 * FIDELITY: level 3 throughout (`e2e/visual/README.md`) — every component here
 * is a REAL import with only `window.fetch` stubbed, and the two admin-tab
 * controls that live 1200 lines deep inside a fetch-driven tab are rendered
 * from the REAL exported class strings rather than a copy. Nothing here can
 * drift from what ships, and nothing reaches a database.
 */
import { useState } from "react";

import { ProfileEditor } from "@/components/marketplace/ProfileEditor";
import { InboxClient } from "@/components/marketplace/InboxClient";
import { DocumentUpload } from "@/components/brand/DocumentUpload";
import { EscrowAutoTopupCard } from "@/components/brand/EscrowAutoTopupCard";
import { CreatorLeaderboard } from "@/components/leaderboard/CreatorLeaderboard";
import { PostCalendar } from "@/components/posts/PostCalendar";
import { PlatformGlyph } from "@/components/posts/InspirationPickerPanel";
import { AdjustmentPanel } from "@/app/admin/escrow/components/AdjustmentPanel";
import { DebtPanel } from "@/app/admin/escrow/components/DebtPanel";
import { ProposalQueue } from "@/app/admin/escrow/components/ProposalQueue";
import { FreezeControls } from "@/app/admin/escrow/components/FreezeControls";
import BrandLibrarySection from "@/app/admin/components/portfolio-builder/BrandLibrarySection";
import { ABSORB_BUTTON_CLASS } from "@/app/admin/components/AdminCampaignsTab";
import { NICHE_CHIP_ON } from "@/app/admin/components/AdminInspirationTab";

import {
  AUTO_TOPUP_OFF,
  CALENDAR_POSTS_ALL_STATUSES,
  CAMPAIGN_DOCUMENTS,
  INQUIRIES,
  LEADERBOARD_ENTRIES,
  OPEN_DEBTS,
  PF_BRANDS,
  PROFILE_EDITOR,
  PROPOSALS,
} from "@/e2e/visual/fixtures/contrast-sev1";

function installStubFetch() {
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    const json = (body: unknown) =>
      ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
    if (url.includes("/api/creator/inquiries")) return json(INQUIRIES);
    if (url.includes("/api/portfolio/profile")) return json(PROFILE_EDITOR);
    if (url.includes("/documents")) return json(CAMPAIGN_DOCUMENTS);
    if (url.includes("/api/admin/portfolio-builder/brands")) return json(PF_BRANDS);
    if (url.includes("/api/posts")) return json(CALENDAR_POSTS_ALL_STATUSES);
    return json({});
  }) as typeof fetch;
}

function Block({ id, title, note, children }: {
  id: string;
  title: string;
  note: string;
  children: React.ReactNode;
}) {
  return (
    <section data-block={id} className="space-y-2">
      <h2 className="text-sm font-semibold text-themed">{title}</h2>
      <p className="text-xs text-themed-dim">{note}</p>
      <div className="rounded-xl border border-themed p-3">{children}</div>
    </section>
  );
}

const noop = () => {};

export function ContrastSev1Controls() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  return (
    <div className="space-y-8">
      {/* ── Dark-mode group: text-white on a token that flips light ───────── */}
      <Block
        id="escrow-proposal"
        title="ProposalQueue — “Approve” (the two-admin money gate)"
        note="bg-[var(--color-success)] + text-white. 1.97:1 in Night — the worst in the app."
      >
        <ProposalQueue proposals={PROPOSALS} onResolved={noop} />
      </Block>

      <Block
        id="escrow-adjustment"
        title="AdjustmentPanel — Credit/Debit sign + “Confirm & post”"
        note="An irreversible ledger write. Drive: click “New manual adjustment”, then “Review adjustment”."
      >
        <AdjustmentPanel brandId="brand-1" brandName="Northwind" onPosted={noop} />
      </Block>

      <Block
        id="escrow-debt"
        title="DebtPanel — “Record repayment” / “Confirm repayment”"
        note="bg-[var(--color-danger)] + text-white. 2.89:1 in Night."
      >
        <DebtPanel brandId="brand-1" debts={OPEN_DEBTS} onRepaid={noop} />
      </Block>

      <Block
        id="escrow-freeze"
        title="FreezeControls — “Confirm freeze” and “Confirm unfreeze”"
        note="Both branches carry the same hardcoded text-white; both panels are opened below."
      >
        <div className="flex flex-wrap gap-4">
          <FreezeControls
            brandId="brand-1"
            status="ACTIVE"
            outstandingDebtCents={0}
            onChanged={noop}
          />
          <FreezeControls
            brandId="brand-2"
            status="FROZEN"
            outstandingDebtCents={42_500}
            onChanged={noop}
          />
        </div>
      </Block>

      <Block
        id="pf-brand-library"
        title="portfolio-builder BrandLibrarySection — “Approve” a submitted brand"
        note="Open the “Review queue” tab to reach it."
      >
        <BrandLibrarySection />
      </Block>

      <Block
        id="admin-absorb"
        title="AdminCampaignsTab — “Absorb” (destructive brand merge)"
        note="The REAL exported class string, rendered on a button. 1.75:1 in Night."
      >
        <button type="button" className={ABSORB_BUTTON_CLASS}>
          Absorb
        </button>
      </Block>

      <Block
        id="admin-niches"
        title="AdminInspirationTab — selected niche chips"
        note="The REAL exported ON-state class strings: current (success) and experimental (warning)."
      >
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={`rounded-full border px-2.5 py-1 text-xs ${NICHE_CHIP_ON.current}`}>
            Beauty (current, on)
          </button>
          <button type="button" className={`rounded-full border px-2.5 py-1 text-xs ${NICHE_CHIP_ON.experimental}`}>
            Fitness (experimental, on)
          </button>
          <button type="button" className="rounded-full border px-2.5 py-1 text-xs surface-secondary border-themed text-themed-muted">
            Gaming (off)
          </button>
        </div>
      </Block>

      {/* ── Light-mode group: invisible on a white surface ────────────────── */}
      <Block
        id="profile-bio"
        title="ProfileEditor — the Bio textarea"
        note="border-white/10 bg-white/5 on a #FFFFFF glass-panel: no fill, no border, no focus ring."
      >
        <ProfileEditor />
      </Block>

      <Block
        id="inbox-tabs"
        title="InboxClient — the selected tab pill"
        note="bg-white/10 on the #FAFAFA page. Which tab is selected is invisible."
      >
        <InboxClient />
      </Block>

      <Block
        id="doc-badges"
        title="DocumentUpload — category badges"
        note="text-purple-300 (1.40:1) and text-gray-300 (1.16:1) on a white card."
      >
        <DocumentUpload campaignId="camp-1" />
      </Block>

      <Block
        id="autotopup"
        title="EscrowAutoTopupCard — the OFF switch"
        note="bg-black/10 track + bg-white thumb, no ring. 1.14:1 — a brand cannot see the control exists."
      >
        <EscrowAutoTopupCard
          config={AUTO_TOPUP_OFF}
          onSave={async () => true}
        />
      </Block>

      <Block
        id="leaderboard-rank"
        title="CreatorLeaderboard — the #1 gold rank chip"
        note="text-white on amber-400. 1.67:1 in BOTH themes."
      >
        <CreatorLeaderboard entries={LEADERBOARD_ENTRIES} />
      </Block>

      <Block
        id="calendar-cancelled"
        title="PostCalendar — the CANCELLED status pill"
        note="text-zinc-400 on a zinc-500/20 tint over white: 1.98:1. Its four siblings are on tokens."
      >
        <PostCalendar />
      </Block>

      <Block
        id="picker-glyph"
        title="InspirationPickerPanel — the platform chip"
        note="The REAL PlatformGlyph on the REAL bg-black/60 chip: theme ink on a fixed-dark surface."
      >
        <div className="flex gap-3">
          {["tiktok", "youtube", "instagram", "snapchat"].map((p) => (
            <div key={p} className="relative h-16 w-16 rounded bg-[#8a8a8a]">
              <div className="absolute top-1 left-1 rounded bg-black/60 px-1 py-0.5 backdrop-blur-sm">
                <PlatformGlyph platform={p} />
              </div>
            </div>
          ))}
        </div>
      </Block>
    </div>
  );
}
