"use client";

/**
 * Visual harness for the MEMBER-FACING half of #1166 — the "Library resources"
 * block added to the REAL `components/community/MemberCourseView.tsx`
 * (`LessonPlayer`) and `components/community/MemberRoadmapView.tsx`. Both are
 * imported, not copied.
 *
 * Both components load themselves from an authenticated GET, so a stub `fetch`
 * is installed during render (before any child effect runs) and answers the two
 * list endpoints from `e2e/visual/fixtures/org-resources.ts`. The course
 * fixture is deliberately TEXT-ONLY (`hasVideo`/`hasPdf` false) so no
 * `/play?asset=` signing request is ever fired and nothing depends on a real
 * asset — the block under review sits below the lesson body either way.
 */
import { useState } from "react";
import { MemberCourseView } from "@/components/community/MemberCourseView";
import { MemberRoadmapView } from "@/components/community/MemberRoadmapView";
import {
  MEMBER_COURSE_PAYLOAD,
  MEMBER_ROADMAP_PAYLOAD,
} from "@/e2e/visual/fixtures/org-resources";

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function installStubFetch() {
  const real = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    if (url.includes("/api/community/member/course")) return jsonResponse(MEMBER_COURSE_PAYLOAD);
    if (url.includes("/api/community/member/roadmap")) return jsonResponse(MEMBER_ROADMAP_PAYLOAD);
    return real(input as RequestInfo, init);
  }) as typeof fetch;
}

export function OrgResourceMemberCourse() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });
  return (
    <div className="mx-auto max-w-6xl space-y-4 p-6">
      <h1 className="text-lg font-semibold text-themed">
        Harness: member course lesson — attached library resources (all four
        kinds + a signing failure + a 214-char title)
      </h1>
      <MemberCourseView communityId="community-fixture" />
    </div>
  );
}

export function OrgResourceMemberRoadmap() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });
  return (
    <div className="mx-auto max-w-3xl space-y-4 p-6">
      <h1 className="text-lg font-semibold text-themed">
        Harness: member roadmap step — attached library resources (step 1 has
        every kind, step 2 has none)
      </h1>
      <MemberRoadmapView communityId="community-fixture" />
    </div>
  );
}
