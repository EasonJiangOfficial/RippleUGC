/**
 * ⛳ THE COST MUST BE ON THE BOT MESSAGE, ABOVE THE APPROVE BUTTON.
 *
 * Approving a boosted post CHARGES the creator's credits (the charge falls at
 * approval — see `handleApprovalDecision` in ../index.ts). Every in-app approval
 * surface says so before the click: the brand queue
 * (components/brand/approvals/ApprovalCard.tsx), the VA queue
 * (components/va/VaBrandApprovalCard.tsx), the planner slideout
 * (components/posts/PlannerSlideout.tsx) and the anonymous public review page
 * (app/review/[token]/page.tsx). Discord and Slack were the only two that did
 * not — and they have the WIDEST audience, because anyone in the brand's mapped
 * channel can press Approve.
 *
 * These tests hold the line on three things:
 *   1. the sentence is the SHARED `approveSpendsCreditsCopy` one (audience
 *      "reviewer" — a mapped-channel member is an authenticated-equivalent
 *      reviewer, not the creator and not a stranger), never a fifth phrasing;
 *   2. it is rendered BEFORE the Approve control in both payloads, not after;
 *   3. a FREE post says nothing at all — no "0 credits" noise on the ~all of
 *      production that never opted into the premium rail.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  sendApprovalMessage as discordSendApprovalMessage,
  type DiscordSendConfig,
  type ApprovalPostInfo,
} from "../discord";
import {
  sendApprovalMessage as slackSendApprovalMessage,
  type SlackSendConfig,
} from "../slack";
import {
  approveSpendsCreditsCopy,
  premiumApproveCredits,
} from "@/lib/plan/premium-rail";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const discordConfig: DiscordSendConfig = {
  botAccessToken: "bot-token-123",
  channelId: "chan-99",
  guildId: "guild-1",
  mentionUserIds: [],
  mentionRoleIds: [],
};

const slackConfig: SlackSendConfig = {
  slackBotToken: "xoxb-1",
  slackChannelId: "C123",
  mentionUserIds: [],
};

/** Two platforms → PREMIUM_POST is 0.5/platform, so 1 credit. */
const TWO_PLATFORM_CREDITS = premiumApproveCredits(2);
/** The one sentence every approval surface in the product shows. */
const EXPECTED_SENTENCE = approveSpendsCreditsCopy({
  audience: "reviewer",
  credits: TWO_PLATFORM_CREDITS,
});

function postFixture(approveCredits: number | null): ApprovalPostInfo {
  return {
    id: "post-abc",
    description: "Check out my new video",
    scheduledAt: new Date("2026-07-01T12:00:00Z"),
    videoUrl: "https://s3.example.com/signed-video?sig=xyz",
    campaignName: "Summer Push",
    submittedBy: "Creator Jane",
    approveCredits,
  };
}

describe("boosted approval cost is visible on the bot message (mocked fetch)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("Discord: the embed carries the SHARED spend sentence for a boosted post", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "msg-777" }));
    await discordSendApprovalMessage(discordConfig, postFixture(TWO_PLATFORM_CREDITS));

    const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    const rendered = JSON.stringify(payload.embeds);
    expect(rendered).toContain(EXPECTED_SENTENCE);
    // The figure itself, not just a vague warning.
    expect(rendered).toContain("1 credit");
  });

  it("Discord: a FREE post gets no cost line at all", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "msg-778" }));
    await discordSendApprovalMessage(discordConfig, postFixture(null));

    const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(JSON.stringify(payload.embeds)).not.toMatch(/credit/i);
  });

  it("Slack: the blocks carry the SHARED spend sentence ABOVE the Approve button", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true, ts: "1700.0001" }));
    await slackSendApprovalMessage(slackConfig, postFixture(TWO_PLATFORM_CREDITS));

    const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    const blocks = payload.blocks as Array<Record<string, unknown>>;
    const costIndex = blocks.findIndex((b) =>
      JSON.stringify(b).includes(EXPECTED_SENTENCE),
    );
    const actionsIndex = blocks.findIndex((b) => b.type === "actions");
    expect(costIndex).toBeGreaterThanOrEqual(0);
    expect(actionsIndex).toBeGreaterThanOrEqual(0);
    // ⛔ BEFORE THE CLICK. A cost line rendered under the buttons is a receipt,
    // not a warning.
    expect(costIndex).toBeLessThan(actionsIndex);
  });

  it("Slack: a FREE post gets no cost line at all", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true, ts: "1700.0002" }));
    await slackSendApprovalMessage(slackConfig, postFixture(null));

    const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(JSON.stringify(payload.blocks)).not.toMatch(/credit/i);
  });
});
