/**
 * lib/ultra/__tests__/script-drop-format-email.test.ts — Ultra viral-script
 * P3 (creator surface), the drop email's "today's format" copy.
 *
 * lib/email/__tests__/ultra-script-drop.test.ts covers the template's own
 * pure formatName gating; THIS file covers the WIRING inside
 * `processCampaign` that resolves the first created row's format NAME and
 * threads it into `buildUltraScriptDropEmail`:
 *   - a format-stamped row (P1 niche match) resolves the name via a single
 *     extra `trendingFormat.findUnique` lookup (independent of the P2
 *     hasOpenAIKey() gate) and the email's html carries the copy;
 *   - no format stamped at all -> the email omits the line and issues ZERO
 *     trendingFormat.findUnique calls;
 *   - the name lookup failing is BEST-EFFORT: the email still sends, just
 *     without the format line — never blocks the drop;
 *   - when the P2 LLM-context format lookup (hasOpenAIKey) ALREADY resolved
 *     the same format id, the email reuses that cached name — NO duplicate
 *     `trendingFormat.findUnique` call.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  listSources: vi.fn(),
  linkReferenceVideo: vi.fn(),
  enqueueEmail: vi.fn(),
  recordAlert: vi.fn(),
  adminRecipients: vi.fn(),
}));

const prismaMock = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  scheduledPost: {
    count: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    findFirst: vi.fn(),
  },
  campaignRefreshLink: { findMany: vi.fn() },
  trendVideo: { findMany: vi.fn() },
  publicCreatorVideo: { findMany: vi.fn() },
  trendingFormatNiche: { findMany: vi.fn() },
  trendingFormat: { findMany: vi.fn(), findUnique: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/refresh/inspiration-read", () => ({
  listCampaignInspirationSourcesFromTargets: (...a: unknown[]) => h.listSources(...a),
}));
vi.mock("@/lib/posts/reference-video", () => ({
  linkReferenceVideo: (...a: unknown[]) => h.linkReferenceVideo(...a),
}));
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: (...a: unknown[]) => h.enqueueEmail(...a),
}));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => h.recordAlert(...a),
}));
vi.mock("@/lib/admin-recipients", () => ({
  adminRecipients: (...a: unknown[]) => h.adminRecipients(...a),
}));

import { runUltraScriptDrop } from "@/lib/ultra/script-drop";

import { ENTITLED_MANAGED_CREATOR } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
const NOW = new Date("2026-07-13T07:00:00.000Z");
const PAST = new Date("2026-01-01T00:00:00.000Z");

const originalOpenAiKey = process.env.OPENAI_API_KEY;
const originalFetch = global.fetch;

function oneCampaignWithNiche() {
  return [
    {
      id: "u1",
      email: "creator@example.com",
      ...ENTITLED_MANAGED_CREATOR,
      name: "Creator",
      campaigns: [
        { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: "niche-1" },
      ],
    },
  ];
}

function oneNicheMatchedVideo() {
  return {
    id: "tv-1",
    caption: "cap",
    transcript: "script text here",
    viewCount: 9000,
    postedAt: new Date("2026-07-12T00:00:00.000Z"),
    format: "Street Interview",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.OPENAI_API_KEY;
  global.fetch = vi.fn();
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.scheduledPost.findMany.mockResolvedValue([]);
  prismaMock.scheduledPost.create.mockResolvedValue({ id: "post-1" });
  prismaMock.scheduledPost.delete.mockResolvedValue({ id: "post-1" });
  prismaMock.scheduledPost.findFirst.mockResolvedValue(null);
  prismaMock.campaignRefreshLink.findMany.mockResolvedValue([]);
  prismaMock.trendVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendingFormatNiche.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.findUnique.mockResolvedValue(null);
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
  h.listSources.mockResolvedValue([]);
  h.linkReferenceVideo.mockResolvedValue(undefined);
  h.enqueueEmail.mockResolvedValue(undefined);
  h.recordAlert.mockResolvedValue(undefined);
  h.adminRecipients.mockResolvedValue(["admin@example.com"]);
});

afterEach(() => {
  process.env.OPENAI_API_KEY = originalOpenAiKey;
  global.fetch = originalFetch;
});

describe("script-drop email — \"today's format\" wiring (P3)", () => {
  it("resolves the format name via ONE extra lookup and includes it in the email", async () => {
    prismaMock.user.findMany.mockResolvedValue(oneCampaignWithNiche());
    prismaMock.trendVideo.findMany.mockResolvedValue([oneNicheMatchedVideo()]);
    prismaMock.trendingFormatNiche.findMany.mockResolvedValue([
      { formatId: "format-abc", format: { name: "Street Interview" } },
    ]);
    prismaMock.trendingFormat.findUnique.mockResolvedValue({ name: "Street Interview" });

    await runUltraScriptDrop(NOW);

    expect(h.enqueueEmail).toHaveBeenCalledTimes(1);
    const emailArg = h.enqueueEmail.mock.calls[0][0];
    expect(emailArg.html).toContain("Today's format:");
    expect(emailArg.html).toContain("Street Interview");
    expect(prismaMock.trendingFormat.findUnique).toHaveBeenCalledWith({
      where: { id: "format-abc" },
      select: { name: true },
    });
  });

  it("omits the format line and issues ZERO trendingFormat.findUnique calls when no row got a format", async () => {
    prismaMock.user.findMany.mockResolvedValue(oneCampaignWithNiche());
    // Video's format label matches NOTHING published — trendingFormatId stays null.
    prismaMock.trendVideo.findMany.mockResolvedValue([oneNicheMatchedVideo()]);
    prismaMock.trendingFormatNiche.findMany.mockResolvedValue([]); // no published format for this niche

    await runUltraScriptDrop(NOW);

    expect(h.enqueueEmail).toHaveBeenCalledTimes(1);
    const emailArg = h.enqueueEmail.mock.calls[0][0];
    expect(emailArg.html).not.toContain("Today's format:");
    expect(prismaMock.trendingFormat.findUnique).not.toHaveBeenCalled();
  });

  it("best-effort: a failing name lookup still sends the email, just without the format line", async () => {
    prismaMock.user.findMany.mockResolvedValue(oneCampaignWithNiche());
    prismaMock.trendVideo.findMany.mockResolvedValue([oneNicheMatchedVideo()]);
    prismaMock.trendingFormatNiche.findMany.mockResolvedValue([
      { formatId: "format-abc", format: { name: "Street Interview" } },
    ]);
    prismaMock.trendingFormat.findUnique.mockRejectedValue(new Error("db blip"));
    const consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    await runUltraScriptDrop(NOW);

    expect(h.enqueueEmail).toHaveBeenCalledTimes(1);
    const emailArg = h.enqueueEmail.mock.calls[0][0];
    expect(emailArg.html).not.toContain("Today's format:");
    expect(emailArg.html).toContain("Open your planner"); // email still sent intact
    consoleWarnSpy.mockRestore();
  });

  it("reuses the P2 LLM-context format name (hasOpenAIKey) — NO duplicate findUnique call", async () => {
    process.env.OPENAI_API_KEY = "sk-test-key";
    // LLM call itself fails (network error) so the row falls back to
    // verbatim — irrelevant to this test, which only cares that the format
    // NAME lookup for the email is deduped against the P2 context fetch.
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(() =>
      Promise.reject(new Error("network error")),
    );
    prismaMock.user.findMany.mockResolvedValue(oneCampaignWithNiche());
    prismaMock.trendVideo.findMany.mockResolvedValue([oneNicheMatchedVideo()]);
    prismaMock.trendingFormatNiche.findMany.mockResolvedValue([
      { formatId: "format-abc", format: { name: "Street Interview" } },
    ]);
    // The P2 LLM-context block queries trendingFormat.findMany for this id.
    prismaMock.trendingFormat.findMany.mockResolvedValue([
      { id: "format-abc", name: "Street Interview", description: "Why it works." },
    ]);

    await runUltraScriptDrop(NOW);

    expect(h.enqueueEmail).toHaveBeenCalledTimes(1);
    const emailArg = h.enqueueEmail.mock.calls[0][0];
    expect(emailArg.html).toContain("Today's format:");
    expect(emailArg.html).toContain("Street Interview");
    // Reused the LLM-context formatMap — no separate findUnique call needed.
    expect(prismaMock.trendingFormat.findUnique).not.toHaveBeenCalled();
  });
});
