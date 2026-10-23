"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { FacebookIcon } from "@/components/ui/PlatformIcon";
import {
  FacebookPagePicker,
  type FacebookPageOption,
} from "@/components/campaigns/FacebookPagePicker";

const avatar = (fill: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><rect width="20" height="20" fill="${fill}"/></svg>`,
  )}`;

const DEAL = "harness-deal";
const ALL: FacebookPageOption[] = [
  { id: "p1", username: "Silqé Brush", campaignId: DEAL, profilePictureUrl: avatar("#c084fc") },
  { id: "p2", username: "Eason.business", campaignId: null, profilePictureUrl: avatar("#38bdf8") },
  {
    id: "p3",
    username: "Studio Page",
    campaignId: "other",
    campaign: { id: "other", name: "Summer Drop" },
  },
];

function fixture(state: string): { pages: FacebookPageOption[]; currentId: string | null; pending: number } {
  if (state === "single") return { pages: [ALL[0]], currentId: "p1", pending: 0 };
  if (state === "prompt") {
    return {
      pages: [
        { ...ALL[0], campaignId: null },
        ALL[1],
        ALL[2],
      ],
      currentId: null,
      pending: 0,
    };
  }
  return { pages: ALL, currentId: "p1", pending: state === "blocked" ? 2 : 0 };
}

export function FacebookPagePickerHarness({ state }: { state: string }) {
  const initial = fixture(state);
  const [pages, setPages] = useState(initial.pages);
  const [currentId, setCurrentId] = useState(initial.currentId);
  const current = pages.find((p) => p.id === currentId) ?? null;

  const select = (id: string) => {
    setPages((prev) =>
      prev.map((p) =>
        p.id === id ? { ...p, campaignId: DEAL } : p.id === currentId ? { ...p, campaignId: null } : p,
      ),
    );
    setCurrentId(id);
  };

  return (
    <div className="min-h-screen bg-[var(--background)]">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-md bg-[color-mix(in_srgb,var(--chart-facebook)_12%,transparent)] border border-themed">
                <FacebookIcon className="w-4 h-4 text-[var(--chart-facebook)]" />
              </div>
              <h3 className="text-[15px] font-medium tracking-[-0.011em] text-themed">Facebook</h3>
            </div>
            <button className="flex items-center gap-1.5 text-xs text-themed-muted hover:text-themed transition-colors border border-themed hover:border-[var(--border-strong)] rounded-lg px-2.5 py-1.5">
              <Plus className="w-3.5 h-3.5" />
              Connect
            </button>
          </div>
          <div className="space-y-2">
            <FacebookPagePicker
              dealId={DEAL}
              pages={pages}
              current={
                current
                  ? { id: current.id, username: current.username, provider: "POST_FOR_ME", expired: false }
                  : null
              }
              pendingCount={initial.pending}
              onSelect={select}
              action={
                current ? (
                  <button
                    aria-label="Disconnect account"
                    className="-mr-1.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-themed-dim hover:text-[var(--color-danger)] hover:bg-[var(--surface-hover)] transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                ) : undefined
              }
            />
          </div>
          <p className="text-xs text-themed-dim mt-3">0 posts via Facebook</p>
        </Card>
      </div>
    </div>
  );
}
