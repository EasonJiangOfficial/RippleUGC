// @vitest-environment jsdom
/**
 * MemberCourseView is the ONE member player for both collections. The `kind`
 * prop decides which endpoint it reads and which words it uses, and nothing
 * else — so a defect fixed in the Course player is fixed for Recorded calls in
 * the same edit.
 *
 * The endpoint assertion is the load-bearing one: a Recorded calls tab that
 * silently reads /member/course would show the member the wrong collection
 * while looking completely correct.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { MemberCourseView } from "@/components/community/MemberCourseView";

vi.mock("next/navigation", () => ({
  useSearchParams: () => ({ get: () => null }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stubFetch(courses: unknown[]) {
  const fetchMock = vi.fn(
    async (_input: RequestInfo | URL) =>
      ({ ok: true, json: async () => ({ courses }) }) as Response,
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const recordedCall = {
  id: "lesson-1",
  title: "Weekly call, 12 Aug",
  description: null,
  textContent: null,
  durationSec: 3600,
  resources: null,
  sortOrder: 0,
  hasVideo: true,
  hasPdf: false,
  hasText: false,
  videoUrl: null,
  pdfUrl: null,
  finished: false,
  // Server-computed: recorded calls skip the watch gate entirely.
  canFinish: true,
  lastPositionSec: 0,
  maxPositionSec: 0,
};

function tree() {
  return [
    {
      id: "group-1",
      title: "Coaching calls",
      summary: null,
      modules: [{ id: "mod-1", title: "August", summary: null, lessons: [recordedCall] }],
    },
  ];
}

describe("MemberCourseView — kind picks the collection", () => {
  it("reads the recorded-calls endpoint when kind is RECORDED_CALLS", async () => {
    const fetchMock = stubFetch(tree());

    render(<MemberCourseView communityId="community-1" kind="RECORDED_CALLS" />);

    await screen.findByText(recordedCall.title);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "/api/community/member/recorded-calls?communityId=community-1",
    );
  });

  it("still reads the course endpoint by default", async () => {
    const fetchMock = stubFetch(tree());

    render(<MemberCourseView communityId="community-1" />);

    await screen.findByText(recordedCall.title);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "/api/community/member/course?communityId=community-1",
    );
  });

  it("says 'recorded calls', not 'course', when the collection is empty", async () => {
    stubFetch([]);

    render(<MemberCourseView communityId="community-1" kind="RECORDED_CALLS" />);

    expect(await screen.findByText("No recorded calls yet.")).toBeTruthy();
  });
});
