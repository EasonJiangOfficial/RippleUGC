/**
 * /api/editor/job-alerts — the route's own contract.
 *
 * The COUNTING and SCOPE rules are pinned against real data in
 * lib/editor/__tests__/job-alerts.test.ts. What is left here is the boundary:
 * the editor gate runs BEFORE any work, the acting user comes from the session
 * and never from the request body, and a preference write refuses rather than
 * minting a profile.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockRequireEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({ requireEditor: () => mockRequireEditor() }));

const mockGet = vi.hoisted(() => vi.fn());
const mockSet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/job-alerts", () => ({
  getEditorJobAlert: (...a: unknown[]) => mockGet(...a),
  setEditorJobEmails: (...a: unknown[]) => mockSet(...a),
}));

import { GET, PATCH } from "../route";

const URL_ = "http://localhost/api/editor/job-alerts";

function patchReq(body: unknown) {
  return new Request(URL_, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireEditor.mockResolvedValue({ userId: "ed1", brandId: "org_a", error: null });
  mockGet.mockResolvedValue({
    inScope: true,
    openJobs: 2,
    capacity: { activeClaims: 0, maxActiveClaims: 6, atCapacity: false },
    emailOnNewJobs: true,
  });
  mockSet.mockResolvedValue(true);
});

describe("GET", () => {
  it("403s a non-editor BEFORE reading anything", async () => {
    mockRequireEditor.mockResolvedValue({
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });

    const res = await GET(new Request(URL_));
    expect(res.status).toBe(403);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it("reads for the SESSION's editor and their acting org", async () => {
    const res = await GET(new Request(URL_));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ openJobs: 2, inScope: true });
    expect(mockGet).toHaveBeenCalledWith("ed1", "org_a");
  });
});

describe("PATCH", () => {
  it("403s a non-editor BEFORE writing anything", async () => {
    mockRequireEditor.mockResolvedValue({
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });

    const res = await PATCH(patchReq({ emailOnNewJobs: false }));
    expect(res.status).toBe(403);
    expect(mockSet).not.toHaveBeenCalled();
  });

  it("400s a non-boolean, so a stray value cannot flip a mail preference", async () => {
    const res = await PATCH(patchReq({ emailOnNewJobs: "false" }));
    expect(res.status).toBe(400);
    expect(mockSet).not.toHaveBeenCalled();
  });

  it("400s a body with no field at all", async () => {
    const res = await PATCH(patchReq({}));
    expect(res.status).toBe(400);
    expect(mockSet).not.toHaveBeenCalled();
  });

  it("⛔ writes the SESSION's editor, ignoring any userId in the body", async () => {
    const res = await PATCH(
      patchReq({ emailOnNewJobs: false, userId: "ed_victim" }),
    );
    expect(res.status).toBe(200);
    expect(mockSet).toHaveBeenCalledWith("ed1", false);
  });

  it("404s when there is no editor profile — it must not mint one", async () => {
    mockSet.mockResolvedValue(false);
    const res = await PATCH(patchReq({ emailOnNewJobs: true }));
    expect(res.status).toBe(404);
  });
});
