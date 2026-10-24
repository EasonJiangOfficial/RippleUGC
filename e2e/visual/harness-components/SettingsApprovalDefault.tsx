"use client";

/**
 * Harness body for app/review/harness/settings-approval-default. The REAL card;
 * `window.fetch` answers PATCH /api/user/profile in memory, so a click in a
 * capture never reaches a server.
 */
import { useState } from "react";
import { ToastProvider } from "@/lib/toast-context";
import { MyDashboardVisibilityCard } from "@/components/settings/MyDashboardVisibilityCard";

function installStubFetch() {
  const passthrough = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : ((input as Request).url ?? input));
    if (url.includes("/api/user/profile")) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      return { ok: true, status: 200, json: async () => body } as unknown as Response;
    }
    return passthrough(input, init);
  }) as typeof fetch;
}

export function SettingsApprovalDefault() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });
  return (
    <ToastProvider>
      <div className="min-h-screen bg-[var(--background)] p-4 sm:p-6">
        <div className="mx-auto max-w-5xl">
          <MyDashboardVisibilityCard hideRoadmap={false} hideTodos={false} requireApprovalByDefault={false} />
        </div>
      </div>
    </ToastProvider>
  );
}
