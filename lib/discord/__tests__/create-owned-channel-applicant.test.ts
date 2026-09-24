import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: {
  $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
    $queryRaw: async () => [],
    user: { findUnique: mocks.user },
    discordMemberProvision: { update: mocks.update },
  }),
} }));
vi.mock("../identity-lock", () => ({ withDiscordRequestDeadline: async (_ms: number, fn: () => Promise<unknown>) => fn() }));
vi.mock("../rest", () => ({ listGuildChannels: mocks.list, createGuildChannel: mocks.create }));

import { createOwnedChannel } from "../create-owned-channel";

it("refuses a support create when an editor application arrives after planning", async () => {
  mocks.user.mockResolvedValue({
    teamMemberships: [],
    editorProfile: { active: true, status: "PENDING" },
  });
  const out = await createOwnedChannel(
    { botToken: "token", guildId: "guild" } as never,
    "discord-id", "row-id", "supportChannelId", false,
    { name: "support-test" } as never,
  );
  expect(out).toEqual({ ok: true, value: null });
  expect(mocks.list).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
});

it("still creates an entitled applicant's creator editing room", async () => {
  mocks.user.mockResolvedValue({
    id: "creator",
    role: "CREATOR",
    isCreatorEnabled: false,
    plan: "PRO",
    stripeSubscriptionId: "sub_paid",
    stripePriceId: "price_1U4ZLzFDeEerKtlLd6oFkqIb",
    trialDecisionMade: true,
    trialEndsAt: null,
    creatorTrialGrantedAt: null,
    planExpiresAt: null,
    isCoachingAccount: false,
    scheduledPosts: [],
    teamMemberships: [],
    editorProfile: { active: true, status: "PENDING" },
  });
  mocks.list.mockResolvedValue({ ok: true, value: [] });
  mocks.create.mockResolvedValue({ ok: true, value: { id: "editing-room" } });
  const out = await createOwnedChannel(
    { botToken: "token", guildId: "guild" } as never,
    "discord-id", "row-id", "editingChannelId", false,
    { name: "editing-test" } as never,
  );
  expect(out).toEqual({ ok: true, value: { id: "editing-room" } });
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.update).toHaveBeenCalledWith({ where: { id: "row-id" }, data: { editingChannelId: "editing-room" } });
});
