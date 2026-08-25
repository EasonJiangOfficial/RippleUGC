// @vitest-environment jsdom
/**
 * After a Ripple-agent planner write, the OPEN planner list must change
 * without a remount. AskProposalCard lives in the HelpWidget overlay, a
 * different tree from PostPlannerTable. The shared signal is
 * `ripple:planner-refresh`.
 *
 * OWNER: the clear worked, but they had to refresh. Follow-up: any agent
 * planner write must update the planner UI immediately.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { AskProposalCard } from "@/components/inspiration/AskProposalCard";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            ...rest
          } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("@/components/posts/VideoThumbnail", () => ({
  VideoThumbnail: () => null,
}));
vi.mock("@/components/posts/ReferenceVideoCell", () => ({
  ReferenceVideoCell: () => null,
}));

const PHRASLY_ID = "post-phrasly-1";
const PHRASLY_TITLE = "Phrasly hook take 2";

function todayAt(hour: number): string {
  const now = new Date();
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    hour,
    0,
    0,
    0,
  ).toISOString();
}

function plannerPost(
  id: string,
  description: string,
): Record<string, unknown> {
  return {
    id,
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    description,
    scheduledAt: todayAt(9),
    campaignId: "camp-1",
    video: null,
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    script: null,
    ultraScriptDroppedAt: null,
    sortOrder: 1000,
    filledFromDriveAt: null,
  };
}

const CAMPAIGNS = [
  {
    id: "camp-1",
    name: "Phrasly",
    color: "#3366ff",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
  },
];

const REMOVAL = {
  status: "pending" as const,
  kind: "remove" as const,
  proposalId: "p1",
  createdAt: "2026-08-22T12:00:00.000Z",
  items: [
    {
      postId: PHRASLY_ID,
      scheduledAt: "2026-09-01T09:00:00.000Z",
      label: PHRASLY_TITLE,
      hasReference: false,
      action: "delete" as const,
    },
  ],
  blocked: null as string | null,
};

const ADD = {
  status: "pending" as const,
  proposalId: "p-add",
  createdAt: "2026-08-22T12:00:00.000Z",
  campaignId: "camp-1",
  batchRunId: "run-add-1",
  items: [
    {
      ref: "p-add:0",
      scheduledAt: todayAt(11),
      referenceType: "TREND_VIDEO" as const,
      referenceId: "v1",
      handle: "alice",
      thumbnailUrl: null,
      postUrl: "https://tiktok.com/1",
      postedAt: null,
      hasScript: true,
    },
  ],
  blocked: null as string | null,
};

function json(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: new Headers(),
  };
}

describe("agent planner writes update the open planner without a remount", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    window.localStorage.clear();
  });

  it("after a successful agent clear, the planner list no longer includes that row", async () => {
    let posts: Record<string, unknown>[] = [
      plannerPost(PHRASLY_ID, PHRASLY_TITLE),
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/inspiration/ask/proposal/")) {
        return json(200, REMOVAL);
      }
      if (url.includes("/api/posts/ensure-daily")) {
        return json(200, { created: 0 });
      }
      if (method === "DELETE" && url.includes(`/api/posts/${PHRASLY_ID}`)) {
        posts = posts.filter((p) => p.id !== PHRASLY_ID);
        return json(200, { success: true });
      }
      if (url.includes("/api/campaigns")) {
        return json(200, CAMPAIGNS);
      }
      if (url.includes("/api/posts")) {
        return json(200, posts);
      }
      return json(404, {});
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <div>
        <PostPlannerTable onRowClick={() => {}} />
        <AskProposalCard proposalId="p1" />
      </div>,
    );

    await waitFor(() => {
      expect(screen.getAllByTestId("planner-row").length).toBe(1);
    });
    expect(screen.getAllByText(PHRASLY_TITLE).length).toBeGreaterThan(0);
    await screen.findByTestId("ask-removal-card");

    await userEvent.click(
      screen.getByRole("button", { name: /Remove 1 from planner/ }),
    );
    await screen.findByText(/Removed 1 row/);

    await waitFor(() => {
      expect(screen.queryByTestId("planner-row")).toBeNull();
    });
    expect(screen.queryByText(PHRASLY_TITLE)).toBeNull();
  });

  it("after a successful agent add, the planner list includes the new row", async () => {
    let posts: Record<string, unknown>[] = [];
    const NEW_ID = "post-new-1";
    const NEW_TITLE = "Study niche hook";

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/inspiration/ask/proposal/")) {
        return json(200, ADD);
      }
      if (url.includes("/api/posts/ensure-daily")) {
        return json(200, { created: 0 });
      }
      if (method === "POST" && url.includes("/api/posts/batch-plan")) {
        posts = [plannerPost(NEW_ID, NEW_TITLE)];
        return json(201, {
          outcomes: [
            { ref: "p-add:0", status: "planned", postId: NEW_ID },
          ],
        });
      }
      if (method === "PATCH" && url.includes("/reference-video")) {
        return json(200, {});
      }
      if (url.includes("/api/campaigns")) {
        return json(200, CAMPAIGNS);
      }
      if (url.includes("/api/posts")) {
        return json(200, posts);
      }
      return json(404, {});
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <div>
        <PostPlannerTable onRowClick={() => {}} />
        <AskProposalCard proposalId="p-add" />
      </div>,
    );

    await waitFor(() => {
      expect(screen.queryByText(NEW_TITLE)).toBeNull();
    });
    await userEvent.click(
      await screen.findByRole("button", { name: /add 1 to planner/i }),
    );
    await screen.findByText(/added 1 row to your planner/i);

    await waitFor(() => {
      expect(screen.getByText(NEW_TITLE)).toBeTruthy();
    });
    expect(screen.getAllByTestId("planner-row").length).toBe(1);
  });
});
