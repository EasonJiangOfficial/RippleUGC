"use client";

/**
 * Visual harness for the LEADER half of #1166 — the `OrgResourcePicker` as it
 * is actually wired into the REAL `app/community/course/page.tsx` lesson row
 * and the REAL `app/community/roadmap/page.tsx` step builder + step row. Both
 * page components are imported, not copied, so the picker is judged in the
 * container it ships in (padding, borders, the surrounding card) rather than in
 * isolation.
 *
 * Every list endpoint each builder loads is answered from
 * `e2e/visual/fixtures/org-resources.ts` by a stub `fetch` installed during
 * render. Mutating calls (PATCH/POST/PUT/DELETE) are answered with a benign
 * `{}` so a driven interaction re-renders instead of throwing — nothing here
 * can reach a database or S3.
 */
import { useState } from "react";
import CourseBuilderPage from "@/app/community/course/page";
import RoadmapBuilderPage from "@/app/community/roadmap/page";
import {
  LEADER_COURSE_PAYLOAD,
  LEADER_ROADMAP_PAYLOAD,
  PICKER_CATALOG,
} from "@/e2e/visual/fixtures/org-resources";

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function installStubFetch() {
  const real = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    const method = (init?.method ?? "GET").toUpperCase();

    if (url.includes("/api/org/resources")) return jsonResponse({ resources: PICKER_CATALOG });
    if (method !== "GET") return jsonResponse({});
    if (url.includes("/api/community/courses")) return jsonResponse(LEADER_COURSE_PAYLOAD);
    if (url.includes("/api/community/roadmap/progress")) return jsonResponse({ progress: null });
    if (url.includes("/api/community/roadmap")) return jsonResponse(LEADER_ROADMAP_PAYLOAD);
    return real(input as RequestInfo, init);
  }) as typeof fetch;
}

export function OrgResourceLeaderCourse() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });
  return <CourseBuilderPage />;
}

export function OrgResourceLeaderRoadmap() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });
  return <RoadmapBuilderPage />;
}
