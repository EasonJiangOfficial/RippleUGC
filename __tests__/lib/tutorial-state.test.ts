/**
 * Tests for lib/tutorial-state.ts
 *
 * All localStorage interactions are handled through an in-memory mock so no
 * real browser environment is required. The module's isBrowser() guard is
 * bypassed by stubbing the global `window` and `localStorage` objects.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// ─── In-memory localStorage mock ─────────────────────────────────────────────

const store: Record<string, string> = {};

const mockLocalStorage = {
  getItem: (key: string) => store[key] ?? null,
  setItem: (key: string, val: string) => {
    store[key] = val;
  },
  removeItem: (key: string) => {
    delete store[key];
  },
};

// Stub globals so isBrowser() returns true and localStorage is our mock.
vi.stubGlobal("window", {});
vi.stubGlobal("localStorage", mockLocalStorage);

// Import after stubbing so the module sees the stubs on first load.
import {
  isTutorialActive,
  isTutorialCompleted,
  getCurrentPhaseIndex,
  getCurrentPhase,
  startTutorial,
  setPhase,
  advancePhase,
  completeTutorial,
  resetTutorial,
  PHASE_ORDER,
  PHASE_ROUTES,
  TOTAL_PHASES,
} from "../../lib/tutorial-state";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function clearStore() {
  for (const key of Object.keys(store)) {
    delete store[key];
  }
}

beforeEach(() => {
  clearStore();
});

// ─── PHASE_ORDER ─────────────────────────────────────────────────────────────

describe("PHASE_ORDER", () => {
  it("has exactly 7 entries", () => {
    expect(PHASE_ORDER).toHaveLength(7);
  });

  it("starts with dashboard", () => {
    expect(PHASE_ORDER[0]).toBe("dashboard");
  });

  it("ends with engagement", () => {
    expect(PHASE_ORDER[PHASE_ORDER.length - 1]).toBe("engagement");
  });

  it("contains all expected phases in order", () => {
    expect(PHASE_ORDER).toEqual([
      "dashboard",
      "campaigns",
      "campaign-detail",
      "inspiration",
      "create-post",
      "finances",
      "engagement",
    ]);
  });

  it("length matches TOTAL_PHASES constant", () => {
    expect(PHASE_ORDER).toHaveLength(TOTAL_PHASES);
  });
});

// ─── PHASE_ROUTES ─────────────────────────────────────────────────────────────

describe("PHASE_ROUTES", () => {
  it("maps dashboard to /dashboard", () => {
    expect(PHASE_ROUTES.dashboard).toBe("/dashboard");
  });

  it("maps campaigns to /campaigns", () => {
    expect(PHASE_ROUTES.campaigns).toBe("/campaigns");
  });

  it("maps campaign-detail to /campaigns", () => {
    expect(PHASE_ROUTES["campaign-detail"]).toBe("/campaigns");
  });

  it("maps accounts to /accounts", () => {
    expect(PHASE_ROUTES.accounts).toBe("/accounts");
  });

  it("maps create-post to /posts/create", () => {
    expect(PHASE_ROUTES["create-post"]).toBe("/posts/create");
  });

  it("maps calendar to /calendar", () => {
    expect(PHASE_ROUTES.calendar).toBe("/calendar");
  });

  it("maps finances to /finances", () => {
    expect(PHASE_ROUTES.finances).toBe("/finances");
  });

  it("maps settings to /settings", () => {
    expect(PHASE_ROUTES.settings).toBe("/settings");
  });

  it("has an entry for every phase in PHASE_ORDER", () => {
    for (const phase of PHASE_ORDER) {
      expect(PHASE_ROUTES[phase]).toBeDefined();
    }
  });
});

// ─── isTutorialActive ─────────────────────────────────────────────────────────

describe("isTutorialActive()", () => {
  it("returns false when key is not set", () => {
    expect(isTutorialActive()).toBe(false);
  });

  it("returns true when key is set to 'true'", () => {
    store["tutorial-active"] = "true";
    expect(isTutorialActive()).toBe(true);
  });

  it("returns false when key is set to any other value", () => {
    store["tutorial-active"] = "false";
    expect(isTutorialActive()).toBe(false);
  });

  it("returns false when key is set to '1'", () => {
    store["tutorial-active"] = "1";
    expect(isTutorialActive()).toBe(false);
  });
});

// ─── isTutorialCompleted ──────────────────────────────────────────────────────

describe("isTutorialCompleted()", () => {
  it("returns false when key is not set", () => {
    expect(isTutorialCompleted()).toBe(false);
  });

  it("returns true when key is set to 'true'", () => {
    store["tutorial-completed"] = "true";
    expect(isTutorialCompleted()).toBe(true);
  });

  it("returns false when key is set to another value", () => {
    store["tutorial-completed"] = "yes";
    expect(isTutorialCompleted()).toBe(false);
  });
});

// ─── getCurrentPhaseIndex ─────────────────────────────────────────────────────

describe("getCurrentPhaseIndex()", () => {
  it("returns 0 when key is not set", () => {
    expect(getCurrentPhaseIndex()).toBe(0);
  });

  it("returns the stored numeric value", () => {
    store["tutorial-current-phase"] = "3";
    expect(getCurrentPhaseIndex()).toBe(3);
  });

  it("returns 0 for a non-numeric stored value (NaN guard)", () => {
    store["tutorial-current-phase"] = "abc";
    expect(getCurrentPhaseIndex()).toBe(0);
  });

  it("clamps to TOTAL_PHASES - 1 when stored value exceeds max", () => {
    store["tutorial-current-phase"] = "99";
    expect(getCurrentPhaseIndex()).toBe(TOTAL_PHASES - 1);
  });

  it("accepts index 0 (first phase)", () => {
    store["tutorial-current-phase"] = "0";
    expect(getCurrentPhaseIndex()).toBe(0);
  });

  it("accepts index at the max boundary (TOTAL_PHASES - 1)", () => {
    store["tutorial-current-phase"] = String(TOTAL_PHASES - 1);
    expect(getCurrentPhaseIndex()).toBe(TOTAL_PHASES - 1);
  });
});

// ─── getCurrentPhase ──────────────────────────────────────────────────────────

describe("getCurrentPhase()", () => {
  it("returns 'dashboard' when no phase is stored (index 0)", () => {
    expect(getCurrentPhase()).toBe("dashboard");
  });

  it("maps index 1 to 'campaigns'", () => {
    store["tutorial-current-phase"] = "1";
    expect(getCurrentPhase()).toBe("campaigns");
  });

  it("maps index 2 to 'campaign-detail'", () => {
    store["tutorial-current-phase"] = "2";
    expect(getCurrentPhase()).toBe("campaign-detail");
  });

  it("maps index 3 to 'inspiration'", () => {
    store["tutorial-current-phase"] = "3";
    expect(getCurrentPhase()).toBe("inspiration");
  });

  it("maps index 4 to 'create-post'", () => {
    store["tutorial-current-phase"] = "4";
    expect(getCurrentPhase()).toBe("create-post");
  });

  it("maps index 5 to 'finances'", () => {
    store["tutorial-current-phase"] = "5";
    expect(getCurrentPhase()).toBe("finances");
  });

  it("maps index 6 to 'engagement' (last phase)", () => {
    store["tutorial-current-phase"] = "6";
    expect(getCurrentPhase()).toBe("engagement");
  });

  it("clamps out-of-range index to last phase", () => {
    store["tutorial-current-phase"] = "10";
    expect(getCurrentPhase()).toBe("engagement");
  });
});

// ─── startTutorial ────────────────────────────────────────────────────────────

describe("startTutorial()", () => {
  it("sets tutorial-active to 'true'", () => {
    startTutorial();
    expect(store["tutorial-active"]).toBe("true");
  });

  it("sets tutorial-current-phase to '0'", () => {
    startTutorial();
    expect(store["tutorial-current-phase"]).toBe("0");
  });

  it("sets tutorial-current-step to '0'", () => {
    startTutorial();
    expect(store["tutorial-current-step"]).toBe("0");
  });

  it("removes tutorial-completed key", () => {
    store["tutorial-completed"] = "true";
    startTutorial();
    expect(store["tutorial-completed"]).toBeUndefined();
  });

  it("resets a previous phase to phase 0", () => {
    store["tutorial-current-phase"] = "5";
    startTutorial();
    expect(store["tutorial-current-phase"]).toBe("0");
  });

  it("isTutorialActive returns true after calling startTutorial", () => {
    startTutorial();
    expect(isTutorialActive()).toBe(true);
  });
});

// ─── setPhase ─────────────────────────────────────────────────────────────────

describe("setPhase()", () => {
  it("updates tutorial-current-phase to the given index", () => {
    setPhase(3);
    expect(store["tutorial-current-phase"]).toBe("3");
  });

  it("resets tutorial-current-step to '0'", () => {
    store["tutorial-current-step"] = "5";
    setPhase(2);
    expect(store["tutorial-current-step"]).toBe("0");
  });

  it("can set phase to 0", () => {
    setPhase(0);
    expect(store["tutorial-current-phase"]).toBe("0");
  });

  it("getCurrentPhase returns the expected phase after setPhase", () => {
    setPhase(4);
    expect(getCurrentPhase()).toBe("create-post");
  });

  it("setPhase(6) maps to 'engagement'", () => {
    setPhase(6);
    expect(getCurrentPhase()).toBe("engagement");
  });
});

// ─── advancePhase ─────────────────────────────────────────────────────────────

describe("advancePhase()", () => {
  it("increments the phase index from 0 to 1", () => {
    store["tutorial-current-phase"] = "0";
    advancePhase();
    expect(store["tutorial-current-phase"]).toBe("1");
  });

  it("returns the name of the next phase", () => {
    store["tutorial-current-phase"] = "0";
    const next = advancePhase();
    expect(next).toBe("campaigns");
  });

  it("advances from campaigns (1) to campaign-detail (2)", () => {
    store["tutorial-current-phase"] = "1";
    const next = advancePhase();
    expect(next).toBe("campaign-detail");
  });

  it("returns null when advancing past the last phase", () => {
    store["tutorial-current-phase"] = String(TOTAL_PHASES - 1);
    const next = advancePhase();
    expect(next).toBeNull();
  });

  it("calls completeTutorial when advancing past the last phase", () => {
    store["tutorial-current-phase"] = String(TOTAL_PHASES - 1);
    advancePhase();
    expect(store["tutorial-completed"]).toBe("true");
    expect(store["tutorial-active"]).toBeUndefined();
  });

  it("resets step index to 0 on advance", () => {
    store["tutorial-current-phase"] = "2";
    store["tutorial-current-step"] = "3";
    advancePhase();
    expect(store["tutorial-current-step"]).toBe("0");
  });
});

// ─── completeTutorial ────────────────────────────────────────────────────────

describe("completeTutorial()", () => {
  it("sets tutorial-completed to 'true'", () => {
    completeTutorial();
    expect(store["tutorial-completed"]).toBe("true");
  });

  it("removes tutorial-active key", () => {
    store["tutorial-active"] = "true";
    completeTutorial();
    expect(store["tutorial-active"]).toBeUndefined();
  });

  it("removes tutorial-current-phase key", () => {
    store["tutorial-current-phase"] = "4";
    completeTutorial();
    expect(store["tutorial-current-phase"]).toBeUndefined();
  });

  it("removes tutorial-current-step key", () => {
    store["tutorial-current-step"] = "2";
    completeTutorial();
    expect(store["tutorial-current-step"]).toBeUndefined();
  });

  it("isTutorialActive returns false after completeTutorial", () => {
    store["tutorial-active"] = "true";
    completeTutorial();
    expect(isTutorialActive()).toBe(false);
  });

  it("isTutorialCompleted returns true after completeTutorial", () => {
    completeTutorial();
    expect(isTutorialCompleted()).toBe(true);
  });
});

// ─── resetTutorial ────────────────────────────────────────────────────────────

describe("resetTutorial()", () => {
  it("removes tutorial-active key", () => {
    store["tutorial-active"] = "true";
    resetTutorial();
    expect(store["tutorial-active"]).toBeUndefined();
  });

  it("removes tutorial-current-phase key", () => {
    store["tutorial-current-phase"] = "3";
    resetTutorial();
    expect(store["tutorial-current-phase"]).toBeUndefined();
  });

  it("removes tutorial-current-step key", () => {
    store["tutorial-current-step"] = "1";
    resetTutorial();
    expect(store["tutorial-current-step"]).toBeUndefined();
  });

  it("removes tutorial-completed key", () => {
    store["tutorial-completed"] = "true";
    resetTutorial();
    expect(store["tutorial-completed"]).toBeUndefined();
  });

  it("removes the legacy tutorial-dashboard-completed key", () => {
    store["tutorial-dashboard-completed"] = "true";
    resetTutorial();
    expect(store["tutorial-dashboard-completed"]).toBeUndefined();
  });

  it("leaves the store empty when all keys were present", () => {
    store["tutorial-active"] = "true";
    store["tutorial-current-phase"] = "5";
    store["tutorial-current-step"] = "2";
    store["tutorial-completed"] = "true";
    store["tutorial-fake-post-created"] = "true";
    store["tutorial-campaign-id"] = "abc";
    store["tutorial-dashboard-completed"] = "true";
    resetTutorial();
    expect(Object.keys(store)).toHaveLength(0);
  });

  it("isTutorialActive returns false after resetTutorial", () => {
    store["tutorial-active"] = "true";
    resetTutorial();
    expect(isTutorialActive()).toBe(false);
  });

  it("isTutorialCompleted returns false after resetTutorial", () => {
    store["tutorial-completed"] = "true";
    resetTutorial();
    expect(isTutorialCompleted()).toBe(false);
  });
});
