/**
 * lib/posts/__tests__/edit-gate-notifications.test.ts — THE MESSAGE ITSELF.
 *
 * The sweep test proves the RIGHT notifier is called for the right verdict.
 * This proves the notifier writes a message a creator can act on, and — the
 * part that actually decides whether the feature works in the field — that the
 * DEDUPE KEY carries the gate.
 *
 * WHY THE KEY IS THE POINT. The hold is re-evaluated on every 60-second worker
 * tick. A per-post key would tell the creator once and then go silent forever,
 * INCLUDING when the situation changes ("the editor delivered — now it's waiting
 * on approval"), which is precisely the moment a new message is informative. A
 * key with no gate in it at all would spam them 1,440 times a day. Keying on
 * (post, gate) bounds the whole hold at three messages, one per distinct step.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const created = vi.hoisted(
  () => [] as Array<Record<string, unknown>>,
);
const behaviour = vi.hoisted(() => ({ mode: "ok" as "ok" | "fail" | "throw" }));

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async (params: Record<string, unknown>) => {
    created.push(params);
    if (behaviour.mode === "throw") throw new Error("transport down");
    return { ok: behaviour.mode === "ok" };
  }),
}));
// The two notifiers under test read nothing from the database, but the module
// they live in does — so prisma is stubbed rather than reached for.
vi.mock("@/lib/prisma", () => ({
  prisma: { editRequest: { findUnique: vi.fn() } },
}));
vi.mock("@/lib/editor/scope", () => ({
  editorsInScopeForRequest: vi.fn(async () => []),
  EDITOR_SCOPE_FANOUT_READ_LIMIT: 50,
}));

import {
  CREATOR_POST_PATH_PREFIX,
  notifyCreatorPostHeldByEditGate,
  notifyCreatorPostNeedsReschedule,
} from "@/lib/editor/notifications";
import {
  EDIT_GATE,
  EDIT_GATE_EXPLANATION,
  EDIT_GATE_LABEL,
  EDIT_GATE_RESCHEDULE_EXPLANATION,
  type EditGateId,
} from "@/lib/posts/edit-gates";

beforeEach(() => {
  created.length = 0;
  behaviour.mode = "ok";
});

const ALL_GATES = Object.values(EDIT_GATE) as EditGateId[];

describe("the hold notification", () => {
  it("is written for EVERY gate, with that gate's shared copy", async () => {
    // Derived from the enum: a fourth gate added without copy fails here rather
    // than sending a creator the word "undefined".
    for (const gate of ALL_GATES) {
      created.length = 0;
      await notifyCreatorPostHeldByEditGate("post_1", "user_1", gate);
      expect(created).toHaveLength(1);
      const n = created[0];
      expect(n.userId).toBe("user_1");
      expect(n.type).toBe("POST_HELD_EDIT_GATE");
      expect(String(n.title)).toContain(EDIT_GATE_LABEL[gate].toLowerCase());
      expect(n.body).toBe(EDIT_GATE_EXPLANATION[gate]);
    }
  });

  it("links to the POST, not the editing board", async () => {
    // Every next action on a held post — add the edit, chase the approval, pick
    // a new time — happens on the post. /editing is the wrong half of it.
    await notifyCreatorPostHeldByEditGate("post_abc", "user_1", EDIT_GATE.EDIT_ATTACHED);
    expect(created[0].linkUrl).toBe(`${CREATOR_POST_PATH_PREFIX}post_abc`);
  });

  it("dedupes per (post, gate) — the same wait is announced ONCE", async () => {
    // 60-second ticks over a multi-day hold would otherwise be ~1,440 identical
    // messages a day.
    await notifyCreatorPostHeldByEditGate("post_1", "u", EDIT_GATE.EDIT_DELIVERED);
    await notifyCreatorPostHeldByEditGate("post_1", "u", EDIT_GATE.EDIT_DELIVERED);
    const keys = created.map((c) => c.dedupeKey);
    expect(keys[0]).toBe(keys[1]);
    expect(String(keys[0])).toContain("post_1");
    expect(String(keys[0])).toContain(EDIT_GATE.EDIT_DELIVERED);
  });

  it("a DIFFERENT gate is a NEW message — the creator's situation changed", async () => {
    // The single most important property here: "the editor delivered, now it's
    // waiting on approval" must reach them.
    await notifyCreatorPostHeldByEditGate("post_1", "u", EDIT_GATE.EDIT_DELIVERED);
    await notifyCreatorPostHeldByEditGate("post_1", "u", EDIT_GATE.BRAND_APPROVAL);
    expect(created[0].dedupeKey).not.toBe(created[1].dedupeKey);
  });

  it("a DIFFERENT post is a new message", async () => {
    await notifyCreatorPostHeldByEditGate("post_1", "u", EDIT_GATE.EDIT_ATTACHED);
    await notifyCreatorPostHeldByEditGate("post_2", "u", EDIT_GATE.EDIT_ATTACHED);
    expect(created[0].dedupeKey).not.toBe(created[1].dedupeKey);
  });

  it("every distinct hold state a post can reach is at most three messages", async () => {
    // The bound, stated as a test rather than as a comment.
    for (const gate of ALL_GATES) {
      for (let tick = 0; tick < 5; tick += 1) {
        await notifyCreatorPostHeldByEditGate("post_1", "u", gate);
      }
    }
    expect(new Set(created.map((c) => c.dedupeKey)).size).toBe(ALL_GATES.length);
  });

  it("sends no email — this wave is in-app only", async () => {
    await notifyCreatorPostHeldByEditGate("post_1", "u", EDIT_GATE.EDIT_ATTACHED);
    expect(created[0].skipEmail).toBe(true);
  });

  it("NEVER throws, whatever the transport does", async () => {
    // A notification failure must not be able to abort a worker tick, and above
    // all must never propagate into the publish path.
    behaviour.mode = "throw";
    await expect(
      notifyCreatorPostHeldByEditGate("post_1", "u", EDIT_GATE.EDIT_ATTACHED),
    ).resolves.toBe(false);
    behaviour.mode = "fail";
    await expect(
      notifyCreatorPostHeldByEditGate("post_1", "u", EDIT_GATE.EDIT_ATTACHED),
    ).resolves.toBe(false);
  });
});

describe("the reschedule prompt", () => {
  it("carries the shared explanation and links to the post", async () => {
    await notifyCreatorPostNeedsReschedule("post_9", "user_9");
    expect(created).toHaveLength(1);
    expect(created[0].type).toBe("POST_NEEDS_RESCHEDULE");
    expect(created[0].userId).toBe("user_9");
    expect(created[0].body).toBe(EDIT_GATE_RESCHEDULE_EXPLANATION);
    expect(created[0].linkUrl).toBe(`${CREATOR_POST_PATH_PREFIX}post_9`);
    expect(created[0].skipEmail).toBe(true);
  });

  it("dedupes per POST — there is exactly one such moment per post", async () => {
    await notifyCreatorPostNeedsReschedule("post_9", "u");
    await notifyCreatorPostNeedsReschedule("post_9", "u");
    expect(created[0].dedupeKey).toBe(created[1].dedupeKey);
    await notifyCreatorPostNeedsReschedule("post_10", "u");
    expect(created[2].dedupeKey).not.toBe(created[0].dedupeKey);
  });

  it("does not collide with a hold notification on the same post", async () => {
    // They mean opposite things ("you cannot post yet" vs "pick a new time"),
    // so one must never suppress the other.
    await notifyCreatorPostHeldByEditGate("post_9", "u", EDIT_GATE.BRAND_APPROVAL);
    await notifyCreatorPostNeedsReschedule("post_9", "u");
    expect(created[0].dedupeKey).not.toBe(created[1].dedupeKey);
  });

  it("NEVER throws", async () => {
    behaviour.mode = "throw";
    await expect(notifyCreatorPostNeedsReschedule("p", "u")).resolves.toBe(false);
  });
});
