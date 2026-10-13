// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import PostDetailPage from "@/app/posts/[id]/page";


const { toastMock, routerMock } = vi.hoisted(() => ({
  toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  routerMock: {
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  },
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "post-1" }),
  useRouter: () => routerMock,
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, ...rest } =
            props;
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

vi.mock("@/components/posts/PostCommentThread", () => ({ PostCommentThread: () => null }));
vi.mock("@/components/posts/PostTranscriptCard", () => ({ PostTranscriptCard: () => null }));
vi.mock("@/components/campaigns/UnlinkButton", () => ({ UnlinkButton: () => null }));
vi.mock("@/components/posts/SendClipsToEditorButton", () => ({
  SendClipsToEditorButton: () => <button>Send clips to editor</button>,
}));

function makePayload(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    description: "test caption",
    script: null,
    hashtags: null,
    firstComment: null,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: "2099-06-09T11:00:00.000Z",
    createdAt: "2026-06-08T11:00:00.000Z",
    video: null,
    campaign: null,
    targets: [],
    logs: [],
    engagementSessions: [],
    totalViews: 0,
    revenue: null,
    videoUrl: null,
    transcript: null,
    transcribedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

function stubFetch(payload: unknown, contact: unknown) {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : String(input);
    if (url.endsWith("/editor-contact")) return { ok: true, json: async () => ({ editorContact: contact }) } as Response;
    if (url.includes("/api/posts/post-1")) {
      return { ok: true, status: 200, json: async () => payload } as Response;
    }
    return { ok: true, status: 200, json: async () => ({}) } as Response;
  }) as unknown as typeof fetch;
}

describe("post detail assigned editor contact", () => {
  const video = { id: "video-1", filename: "Final.mp4", storagePath: "final.mp4", mimeType: "video/mp4", sizeBytes: "100" };
  const targets = [{ id: "target-1", status: "SCHEDULED", connectedAccount: { id: "account-1", platform: "INSTAGRAM", username: "creator" }, metrics: null }];

  // A plain Editing card is a label (owner, 2026-10-13): with no job clock its
  // scheduled video is final exactly like a Filming card's.
  it.each(["FILMING", "EDITING"])("hides editor handoff after a final video is scheduled (%s column)", async (creativePhase) => {
    stubFetch(makePayload({ video, targets, creativePhase }), null);
    render(<PostDetailPage />);
    await screen.findByText("Final.mp4");
    expect(screen.queryByRole("button", { name: "Send clips to editor" })).toBeNull();
  });

  it.each([
    { status: "PENDING_APPROVAL", video, targets },
    { video: null, targets },
    { video, targets: [] },
    // A real named hand-off: the claim clock is the job, not the column.
    { video, targets, creativePhase: "EDITING", editClaimDueAt: "2099-01-01T00:00:00.000Z" },
    { video, targets, creativePhase: "FEEDBACK", editedVideo: { id: "returned-cut", filename: "Returned cut.mp4" } },
  ])("preserves unfinished editing workflows: %j", async (overrides) => {
    stubFetch(makePayload(overrides), { state: "WAITING", name: null, discordUsername: null, discordMention: null });
    render(<PostDetailPage />);
    expect(await screen.findByRole("button", { name: "Send clips to editor" })).toBeInTheDocument();
    if (overrides.creativePhase === "EDITING") expect(await screen.findByText("Waiting for an editor")).toBeInTheDocument();
    if (overrides.creativePhase === "FEEDBACK") expect(await screen.findByText("Returned cut.mp4")).toBeInTheDocument();
  });

  it.each(["EDITING", "FEEDBACK"])("shows the assigned editor while %s and copies a Discord mention", async (creativePhase) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    stubFetch(makePayload({ status: "DRAFT", creativePhase, editedVideo: creativePhase === "FEEDBACK" ? { id: "returned-cut", filename: "Returned cut.mp4" } : null }), { state: "ASSIGNED", name: "Participating editor", discordUsername: "assigned.editor", discordMention: "<@100000000000000011>" });
    render(<PostDetailPage />);
    expect(await screen.findByText("@assigned.editor")).toBeInTheDocument();
    if (creativePhase === "FEEDBACK") expect(screen.getByText("Returned cut.mp4")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy editor Discord mention" }));
    expect(writeText).toHaveBeenCalledWith("<@100000000000000011>");
  });
  it("shows waiting when the pool has not assigned an editor", async () => {
    stubFetch(makePayload({ status: "DRAFT", creativePhase: "EDITING" }), { state: "WAITING", name: null, discordUsername: null, discordMention: null });
    render(<PostDetailPage />);
    expect(await screen.findByText("Waiting for an editor")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy editor Discord mention" })).toBeNull();
  });
  it("does not invent a username for the assigned editor", async () => {
    stubFetch(makePayload({ status: "DRAFT", creativePhase: "FEEDBACK" }), { state: "ASSIGNED", name: "Participating editor", discordUsername: null, discordMention: null });
    render(<PostDetailPage />);
    expect(await screen.findByText("Discord username unavailable")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy editor Discord mention" })).toBeNull();
  });
});
