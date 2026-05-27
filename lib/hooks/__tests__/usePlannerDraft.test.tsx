// @vitest-environment jsdom
/**
 * usePlannerDraft — covers the persistence contract:
 *   - read-on-mount, debounced writes, sync clear
 *   - schema-version guard, 30-day TTL, 1h "old" boundary
 *   - corrupt-JSON safety, missing-storage safety
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import {
  usePlannerDraft,
  buildContextKey,
  readPlannerDraftSync,
  PLANNER_DRAFT_KEY_PREFIX,
  PLANNER_DRAFT_VERSION,
  PLANNER_DRAFT_TTL_MS,
  PLANNER_DRAFT_OLD_THRESHOLD_MS,
  type PlannerDraft,
} from "@/lib/hooks/usePlannerDraft";

const USER_ID = "user-abc";
const CTX = "new:camp-1:2026-05-27:0";
const STORAGE_KEY = `${PLANNER_DRAFT_KEY_PREFIX}:${USER_ID}:${CTX}`;
const DEBOUNCE_MS = 500;

function makeStoredDraft(overrides: Partial<PlannerDraft> = {}): PlannerDraft {
  return {
    version: PLANNER_DRAFT_VERSION,
    updatedAt: new Date().toISOString(),
    videoUploadedPath: null,
    selectedAccountIds: [],
    caption: "",
    hashtags: "",
    scheduledAt: null,
    campaignId: null,
    ...overrides,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("usePlannerDraft — initial read", () => {
  it("returns null draft when storage is empty", () => {
    const { result } = renderHook(() => usePlannerDraft(USER_ID, CTX));
    expect(result.current.draft).toBeNull();
    expect(result.current.staleness).toBeNull();
  });

  it("loads a fresh persisted draft on mount", () => {
    const stored = makeStoredDraft({
      caption: "hello world",
      selectedAccountIds: ["acc-1", "acc-2"],
      videoUploadedPath: "video-123",
    });
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));

    const { result } = renderHook(() => usePlannerDraft(USER_ID, CTX));
    expect(result.current.draft?.caption).toBe("hello world");
    expect(result.current.draft?.selectedAccountIds).toEqual(["acc-1", "acc-2"]);
    expect(result.current.draft?.videoUploadedPath).toBe("video-123");
    expect(result.current.staleness).toBe("fresh");
  });
});

describe("usePlannerDraft — saveDraft (debounced)", () => {
  it("does not write to localStorage before the debounce delay", () => {
    const { result } = renderHook(() => usePlannerDraft(USER_ID, CTX));

    act(() => {
      result.current.saveDraft({ caption: "draft text" });
    });
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();

    act(() => {
      vi.advanceTimersByTime(DEBOUNCE_MS - 1);
    });
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("writes after the 500ms debounce window elapses", () => {
    const { result } = renderHook(() => usePlannerDraft(USER_ID, CTX));

    act(() => {
      result.current.saveDraft({ caption: "draft text", hashtags: "#fyp" });
    });
    act(() => {
      vi.advanceTimersByTime(DEBOUNCE_MS);
    });

    const raw = window.localStorage.getItem(STORAGE_KEY);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!) as PlannerDraft;
    expect(parsed.caption).toBe("draft text");
    expect(parsed.hashtags).toBe("#fyp");
    expect(parsed.version).toBe(PLANNER_DRAFT_VERSION);
  });

  it("coalesces multiple rapid writes into one flush", () => {
    const { result } = renderHook(() => usePlannerDraft(USER_ID, CTX));
    const setItemSpy = vi.spyOn(window.localStorage.__proto__, "setItem");

    act(() => {
      result.current.saveDraft({ caption: "a" });
      result.current.saveDraft({ caption: "ab" });
      result.current.saveDraft({ caption: "abc" });
    });
    act(() => {
      vi.advanceTimersByTime(DEBOUNCE_MS);
    });

    expect(setItemSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!) as PlannerDraft;
    expect(parsed.caption).toBe("abc");
    setItemSpy.mockRestore();
  });

  it("merges new partials onto previously persisted fields", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(
        makeStoredDraft({ caption: "old", hashtags: "#a", videoUploadedPath: "v1" }),
      ),
    );

    const { result } = renderHook(() => usePlannerDraft(USER_ID, CTX));
    act(() => {
      result.current.saveDraft({ caption: "new" });
    });
    act(() => {
      vi.advanceTimersByTime(DEBOUNCE_MS);
    });

    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!) as PlannerDraft;
    expect(parsed.caption).toBe("new");
    expect(parsed.hashtags).toBe("#a");
    expect(parsed.videoUploadedPath).toBe("v1");
  });
});

describe("usePlannerDraft — clearDraft", () => {
  it("removes the key from storage and cancels any pending write", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(makeStoredDraft({ caption: "existing" })),
    );
    const { result } = renderHook(() => usePlannerDraft(USER_ID, CTX));

    act(() => {
      result.current.saveDraft({ caption: "about to be cleared" });
    });
    act(() => {
      result.current.clearDraft();
    });
    act(() => {
      vi.advanceTimersByTime(DEBOUNCE_MS * 2);
    });

    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});

describe("usePlannerDraft — TTL and staleness", () => {
  it("auto-deletes drafts older than 30 days and returns null", () => {
    const ancient = new Date(Date.now() - PLANNER_DRAFT_TTL_MS - 60_000).toISOString();
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(makeStoredDraft({ caption: "stale", updatedAt: ancient })),
    );

    const { result } = renderHook(() => usePlannerDraft(USER_ID, CTX));
    expect(result.current.draft).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("classifies < 1h as fresh", () => {
    const recent = new Date(Date.now() - 5 * 60 * 1000).toISOString(); // 5 min ago
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(makeStoredDraft({ caption: "x", updatedAt: recent })),
    );
    const { result } = renderHook(() => usePlannerDraft(USER_ID, CTX));
    expect(result.current.staleness).toBe("fresh");
  });

  it("classifies between 1h and 30d as old", () => {
    const oldish = new Date(
      Date.now() - (PLANNER_DRAFT_OLD_THRESHOLD_MS + 60_000),
    ).toISOString();
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(makeStoredDraft({ caption: "x", updatedAt: oldish })),
    );
    const { result } = renderHook(() => usePlannerDraft(USER_ID, CTX));
    expect(result.current.staleness).toBe("old");
  });
});

describe("usePlannerDraft — corruption and version guards", () => {
  it("rejects drafts with a mismatched version and removes the key", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ...makeStoredDraft({ caption: "x" }),
        version: 99,
      }),
    );
    const { result } = renderHook(() => usePlannerDraft(USER_ID, CTX));
    expect(result.current.draft).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("ignores corrupted JSON and removes the key without crashing", () => {
    window.localStorage.setItem(STORAGE_KEY, "{not valid json");
    expect(() => renderHook(() => usePlannerDraft(USER_ID, CTX))).not.toThrow();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("returns null when userId is missing (no scoping = no draft)", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(makeStoredDraft({ caption: "x" })),
    );
    const { result } = renderHook(() => usePlannerDraft(null, CTX));
    expect(result.current.draft).toBeNull();
  });
});

describe("readPlannerDraftSync", () => {
  it("returns the same shape the hook would load", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(makeStoredDraft({ caption: "synced" })),
    );
    const result = readPlannerDraftSync(USER_ID, CTX);
    expect(result?.draft.caption).toBe("synced");
    expect(result?.staleness).toBe("fresh");
  });

  it("returns null when userId is missing", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(makeStoredDraft({ caption: "x" })),
    );
    expect(readPlannerDraftSync(null, CTX)).toBeNull();
  });

  it("removes corrupt entries on read", () => {
    window.localStorage.setItem(STORAGE_KEY, "{not json");
    expect(readPlannerDraftSync(USER_ID, CTX)).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});

describe("buildContextKey", () => {
  it("produces a stable shape for new posts", () => {
    expect(
      buildContextKey({
        mode: "new",
        campaignId: "camp-1",
        prefillDate: "2026-05-27",
        slotIndex: 0,
      }),
    ).toBe("new:camp-1:2026-05-27:0");
  });

  it("produces a stable shape for edits", () => {
    expect(buildContextKey({ mode: "edit", postId: "post-xyz" })).toBe(
      "edit:post-xyz",
    );
  });

  it("falls back to empty parts for missing optional new-mode args", () => {
    expect(buildContextKey({ mode: "new" })).toBe("new:::0");
  });

  it("throws if edit mode is missing postId", () => {
    expect(() => buildContextKey({ mode: "edit" })).toThrow();
  });
});
