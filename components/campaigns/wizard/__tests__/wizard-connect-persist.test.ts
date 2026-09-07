// @vitest-environment jsdom
/**
 * wizard-connect-persist — the sessionStorage layer that keeps the join
 * wizard's in-progress state (step + edits + connected platforms) alive across
 * an inline-connect OAuth round-trip (mobile / popup-blocked same-tab redirect).
 *
 * Adversarial coverage: a simulated round-trip (persist → clear runtime state →
 * read back) MUST restore step + edits; malformed / cross-master / cleared
 * state MUST NOT leak; and — the deliberate wizard invariant — persistence is
 * sessionStorage-ONLY, so nothing durable survives an abandon.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  readWizardConnectState,
  persistWizardConnectState,
  clearWizardConnectState,
  type WizardConnectState,
} from "@/components/campaigns/wizard/wizard-connect-persist";

const MASTER = "master-abc";

beforeEach(() => {
  window.sessionStorage.clear();
});

describe("persist + read round-trip", () => {
  it("restores step, edits, and connected platforms after a simulated round-trip", () => {
    const state: WizardConnectState = {
      step: 5,
      edits: { name: "My Campaign", dailyVideos: 3, notes: "hi" },
      connectedPlatforms: ["instagram", "tiktok"],
      selectedAccountIds: ["acct-1", "acct-2"],
    };
    persistWizardConnectState(MASTER, state);

    // Simulate the page unloading + remounting: only sessionStorage survives.
    const restored = readWizardConnectState(MASTER);
    expect(restored).toEqual(state);
  });

  // The accounts the joiner TICKED on step 5 are the finish-commit's primary
  // attach instruction (`connectedAccountIds`). Losing them across a same-tab
  // OAuth round-trip would silently discard the creator's choice and fall the
  // server back to its platform heuristic — the exact guess that made step 5
  // attach an account the creator never picked.
  it("round-trips the picked account ids, de-duplicated and case-PRESERVING (ids are opaque)", () => {
    persistWizardConnectState(MASTER, {
      step: 5,
      edits: {},
      connectedPlatforms: [],
      selectedAccountIds: ["Acct-A", "acct-b", "Acct-A"],
    });
    expect(readWizardConnectState(MASTER)?.selectedAccountIds).toEqual([
      "Acct-A",
      "acct-b",
    ]);
  });

  // Owner, 2026-08-14: "the first step should be choosing whether it's
  // boosted or normal" — Step 1 is the ONLY place the join wizard sets this,
  // so a same-tab OAuth round-trip (or any refresh mid-wizard) that restores
  // PAST step 1 without carrying it forward would strand the joiner at
  // Review: Finish permanently disabled, no picker in sight to fix it.
  it("round-trips the Step-1 fulfilment choice across a simulated round-trip", () => {
    persistWizardConnectState(MASTER, {
      step: 6,
      edits: {},
      connectedPlatforms: [],
      selectedAccountIds: [],
      fulfilment: "BOOSTED",
    });
    expect(readWizardConnectState(MASTER)?.fulfilment).toBe("BOOSTED");
  });

  it("a snapshot written before the fulfilment choice existed restores with it undefined (never throws, never defaults)", () => {
    window.sessionStorage.setItem(
      `ripple-join-wizard-connect:${MASTER}`,
      JSON.stringify({ step: 6, edits: {}, connectedPlatforms: [] }),
    );
    expect(readWizardConnectState(MASTER)?.fulfilment).toBeUndefined();
  });

  it("rejects a tampered/invalid fulfilment value rather than trusting it", () => {
    window.sessionStorage.setItem(
      `ripple-join-wizard-connect:${MASTER}`,
      JSON.stringify({ step: 6, edits: {}, connectedPlatforms: [], fulfilment: "FREE" }),
    );
    expect(readWizardConnectState(MASTER)?.fulfilment).toBeUndefined();
  });

  // Owner, 2026-08-14: "if I refresh mid creating campaign it should store
  // my answers... with all the answers loaded in" — name/color (JoinStepBasics,
  // CASE B), personal notes (Review), and the current hashtags/daily-limit
  // step all have no OTHER durability before Continue/Finish, so this
  // snapshot is the only thing keeping them alive across a refresh.
  it("round-trips basicsDraft, stepDraft, and notesDraft", () => {
    persistWizardConnectState(MASTER, {
      step: 2,
      edits: {},
      connectedPlatforms: [],
      selectedAccountIds: [],
      basicsDraft: { name: "Renamed", color: "#10b981" },
      stepDraft: { defaultHashtags: "#typed" },
      notesDraft: "half a note",
    });
    const restored = readWizardConnectState(MASTER);
    expect(restored?.basicsDraft).toEqual({ name: "Renamed", color: "#10b981" });
    expect(restored?.stepDraft).toEqual({ defaultHashtags: "#typed" });
    expect(restored?.notesDraft).toBe("half a note");
  });

  it("rejects a malformed basicsDraft/stepDraft rather than trusting them", () => {
    window.sessionStorage.setItem(
      `ripple-join-wizard-connect:${MASTER}`,
      JSON.stringify({
        step: 2,
        edits: {},
        connectedPlatforms: [],
        basicsDraft: { name: 5, color: null },
        stepDraft: { dailyVideos: "five" },
      }),
    );
    const restored = readWizardConnectState(MASTER);
    expect(restored?.basicsDraft).toBeUndefined();
    expect(restored?.stepDraft).toBeUndefined();
  });

  it("a later persist call with NO stepDraft replaces the whole record — a previous step's value never leaks forward", () => {
    persistWizardConnectState(MASTER, {
      step: 3,
      edits: {},
      connectedPlatforms: [],
      selectedAccountIds: [],
      stepDraft: { defaultHashtags: "#a" },
    });
    persistWizardConnectState(MASTER, {
      step: 4,
      edits: {},
      connectedPlatforms: [],
      selectedAccountIds: [],
    });
    expect(readWizardConnectState(MASTER)?.stepDraft).toBeUndefined();
  });

  it("a snapshot written BEFORE account picking existed restores with an empty selection (never throws)", () => {
    window.sessionStorage.setItem(
      `ripple-join-wizard-connect:${MASTER}`,
      JSON.stringify({ step: 5, edits: { name: "x" }, connectedPlatforms: ["tiktok"] }),
    );
    const restored = readWizardConnectState(MASTER);
    expect(restored?.selectedAccountIds).toEqual([]);
    expect(restored?.connectedPlatforms).toEqual(["tiktok"]);
  });

  it("filters non-string account-id entries", () => {
    window.sessionStorage.setItem(
      `ripple-join-wizard-connect:${MASTER}`,
      JSON.stringify({
        step: 5,
        edits: {},
        connectedPlatforms: [],
        selectedAccountIds: ["acct-1", 42, null, "acct-2"],
      }),
    );
    expect(readWizardConnectState(MASTER)?.selectedAccountIds).toEqual([
      "acct-1",
      "acct-2",
    ]);
  });

  it("de-duplicates and lowercases connected platforms", () => {
    persistWizardConnectState(MASTER, {
      step: 5,
      edits: {},
      connectedPlatforms: ["Instagram", "INSTAGRAM", "tiktok"],
    });
    expect(readWizardConnectState(MASTER)?.connectedPlatforms).toEqual([
      "instagram",
      "tiktok",
    ]);
  });

  it("overwrites a prior snapshot for the same master (latest wins)", () => {
    persistWizardConnectState(MASTER, {
      step: 2,
      edits: { name: "old" },
      connectedPlatforms: [],
    });
    persistWizardConnectState(MASTER, {
      step: 5,
      edits: { name: "new" },
      connectedPlatforms: ["youtube"],
    });
    const restored = readWizardConnectState(MASTER);
    expect(restored?.step).toBe(5);
    expect(restored?.edits).toEqual({ name: "new" });
    expect(restored?.connectedPlatforms).toEqual(["youtube"]);
  });
});

describe("isolation + cleanup", () => {
  it("keys by master — a different master reads nothing", () => {
    persistWizardConnectState(MASTER, {
      step: 5,
      edits: { name: "x" },
      connectedPlatforms: ["tiktok"],
    });
    expect(readWizardConnectState("other-master")).toBeNull();
  });

  it("clear removes the snapshot (abandon / finish)", () => {
    persistWizardConnectState(MASTER, {
      step: 5,
      edits: { name: "x" },
      connectedPlatforms: [],
    });
    clearWizardConnectState(MASTER);
    expect(readWizardConnectState(MASTER)).toBeNull();
  });

  it("returns null for absent state", () => {
    expect(readWizardConnectState(MASTER)).toBeNull();
  });
});

describe("malformed / hostile stored values", () => {
  it("returns null for non-JSON", () => {
    window.sessionStorage.setItem(
      `ripple-join-wizard-connect:${MASTER}`,
      "{not json",
    );
    expect(readWizardConnectState(MASTER)).toBeNull();
  });

  it("returns null when step is missing/non-numeric", () => {
    window.sessionStorage.setItem(
      `ripple-join-wizard-connect:${MASTER}`,
      JSON.stringify({ edits: { a: 1 }, connectedPlatforms: [] }),
    );
    expect(readWizardConnectState(MASTER)).toBeNull();
  });

  it("coerces a non-object edits and non-array platforms to safe defaults", () => {
    window.sessionStorage.setItem(
      `ripple-join-wizard-connect:${MASTER}`,
      JSON.stringify({ step: 5, edits: "nope", connectedPlatforms: "nope" }),
    );
    expect(readWizardConnectState(MASTER)).toEqual({
      step: 5,
      edits: {},
      connectedPlatforms: [],
      selectedAccountIds: [],
    });
  });

  it("filters non-string platform entries", () => {
    window.sessionStorage.setItem(
      `ripple-join-wizard-connect:${MASTER}`,
      JSON.stringify({
        step: 5,
        edits: {},
        connectedPlatforms: ["tiktok", 42, null, "youtube"],
      }),
    );
    expect(readWizardConnectState(MASTER)?.connectedPlatforms).toEqual([
      "tiktok",
      "youtube",
    ]);
  });

  it("empty master id is a no-op (never throws, reads null)", () => {
    expect(() =>
      persistWizardConnectState("", { step: 5, edits: {}, connectedPlatforms: [] }),
    ).not.toThrow();
    expect(readWizardConnectState("")).toBeNull();
  });
});
