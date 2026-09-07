"use client";

/**
 * Real `WorkspaceShell` + the editor layout's own nav/badge props, over a
 * stubbed `window.fetch` (the assignee nav probes `/api/editor/videos`, which
 * must never be reached from a harness). Content is two plain cards so the
 * only thing under review is the band the SHELL leaves above the first one.
 */
import { LayoutDashboard, ListChecks, Wallet } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { WorkspaceShell } from "@/components/layout/WorkspaceShell";

const NAV = [
  { name: "Dashboard", href: "/editor/dashboard", icon: LayoutDashboard },
  { name: "Jobs", href: "/editor/jobs", icon: ListChecks },
  { name: "Earnings", href: "/editor/earnings", icon: Wallet },
] as const;

export function EditorShellHarness() {
  if (typeof window !== "undefined") {
    window.fetch = (async () =>
      new Response(JSON.stringify({ students: [], hasOrgRelationship: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof window.fetch;
  }

  // `app/review/harness/layout.tsx` wraps every harness page in AppLayout's
  // content gutter. The shell IS the gutter here, so escape that wrapper
  // entirely and take the whole viewport — otherwise the capture measures the
  // harness's padding on top of the shell's and lies about both.
  return (
    <div className="fixed inset-0 z-50 bg-[var(--background)]">
    <WorkspaceShell
      roleLabel="Editor"
      homeHref="/editor/dashboard"
      settingsHref="/editor/settings"
      navItems={NAV}
      assigneeNav={{
        sectionLabel: "Your clients",
        listEndpoint: "/api/editor/videos",
        responseKey: "students",
        hrefFor: (id) => `/editor/${id}`,
        shouldShow: (json) => json.hasOrgRelationship === true,
      }}
      assigneeNavPosition="bottom"
      mobileBadge={
        <span className="shrink-0 rounded-sm border border-current px-1.5 py-0.5 font-mono text-micro uppercase text-themed-muted">
          Editor
        </span>
      }
    >
      <div className="space-y-4">
        <Card data-testid="harness-first-card" className="p-5">
          <h2 className="text-lg font-semibold text-themed">First card</h2>
          <p className="text-sm text-themed-muted">
            The band above this card is what the shell contributes.
          </p>
        </Card>
        <Card className="p-5">
          <h2 className="text-lg font-semibold text-themed">Second card</h2>
        </Card>
      </div>
    </WorkspaceShell>
    </div>
  );
}
