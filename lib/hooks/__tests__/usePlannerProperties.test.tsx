// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePlannerProperties } from "../usePlannerProperties";
import { defaultPlannerConfig } from "@/lib/planner/properties";
const response = (data: unknown, status = 200) => ({ ok: status === 200, status, json: async () => data });
afterEach(() => vi.unstubAllGlobals());
describe("usePlannerProperties", () => {
  it("pins a configuration edit to the revision it was rendered from", async () => {
    const fetch = vi.fn().mockResolvedValue(response({ revision: 1, config: defaultPlannerConfig(), values: {} }));
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => usePlannerProperties(["post"]));
    await waitFor(() => expect(result.current.ready).toBe(true));
    const originalSave = result.current.saveConfig;
    fetch.mockResolvedValueOnce(response({ revision: 2, config: defaultPlannerConfig(), values: {} }));
    await act(async () => { await result.current.reload(); });
    fetch.mockResolvedValueOnce(response({ error: "Changed in another tab" }, 409));
    await act(async () => { expect(await originalSave(defaultPlannerConfig())).toBe(false); });
    expect(JSON.parse(fetch.mock.calls.at(-1)![1].body).revision).toBe(1);
    expect(result.current.error).toContain("Changed");
  });
  it("never presents failed saves as saved values", async () => {
    const fetch = vi.fn().mockResolvedValue(response({ revision: 0, config: defaultPlannerConfig(), values: {} }));
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => usePlannerProperties(["post"]));
    await waitFor(() => expect(result.current.ready).toBe(true));
    fetch.mockRejectedValueOnce(new Error("Network unavailable"));
    await act(async () => { expect(await result.current.saveValue("post", "property", "not saved")).toBe(false); });
    expect(result.current.values).toEqual({}); expect(result.current.saving).toBe(false); expect(result.current.error).toBe("Network unavailable");
  });
  it("invalidates an old read that completes after an acknowledged write", async () => {
    const fetch = vi.fn().mockResolvedValue(response({ revision: 0, config: defaultPlannerConfig(), values: {} }));
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => usePlannerProperties(["post"]));
    await waitFor(() => expect(result.current.ready).toBe(true));
    let finishRead!: (data: ReturnType<typeof response>) => void;
    let finishWrite!: (data: ReturnType<typeof response>) => void;
    fetch.mockImplementationOnce(() => new Promise(resolve => { finishWrite = resolve; }));
    let writing!: Promise<boolean>;
    act(() => { writing = result.current.saveConfig(defaultPlannerConfig()); });
    fetch.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
    let reading!: Promise<void>;
    act(() => { reading = result.current.reload(); });
    await act(async () => { finishWrite(response({ revision: 1, config: defaultPlannerConfig() })); await writing; });
    await act(async () => { finishRead(response({ revision: 0, config: defaultPlannerConfig(), values: {} })); await reading; });
    expect(result.current.snapshotRevision).toBe(1);
  });
});
