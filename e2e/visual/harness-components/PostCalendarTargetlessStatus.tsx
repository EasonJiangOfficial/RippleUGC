"use client";

/**
 * Visual harness for task #129 — the REAL `components/posts/PostCalendar.tsx`
 * showing the targetless-row display fix in the month view's "selected day"
 * panel (the one surface in this component that renders the raw status
 * badge). Imported, not copied. Nothing here reaches a database.
 */
import { useState } from "react";
import { PostCalendar } from "@/components/posts/PostCalendar";
import { CALENDAR_POSTS } from "@/e2e/visual/fixtures/post-calendar-targetless-status";

function installStubFetch() {
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    const json = (body: unknown) =>
      ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
    if (url.includes("/api/posts")) return json(CALENDAR_POSTS);
    return json({});
  }) as typeof fetch;
}

export function PostCalendarTargetlessStatus() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  return (
    <div className="p-4">
      <PostCalendar />
    </div>
  );
}
