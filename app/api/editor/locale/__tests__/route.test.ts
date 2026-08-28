/**
 * /api/editor/locale — the route's own contract.
 *
 * The lookup rules are pinned in lib/i18n/__tests__/catalogue.test.ts. What is
 * left here is the boundary: the editor gate runs BEFORE any read or write, the
 * acting user comes from the SESSION and never from the request body, an
 * unknown language is refused rather than persisted, and COUNTRY IS NEVER
 * WRITTEN here — it is asked once, on the application form, and settings must
 * not be able to silently re-seed somebody's language from it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockRequireEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => mockRequireEditor(),
}));

const mockFindUnique = vi.hoisted(() => vi.fn());
const mockUpdate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => mockFindUnique(...a),
      update: (...a: unknown[]) => mockUpdate(...a),
    },
  },
}));

import { GET, PATCH } from "../route";

const URL_ = "http://localhost/api/editor/locale";

function patchReq(body: unknown) {
  return new Request(URL_, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireEditor.mockResolvedValue({ userId: "ed1", error: null });
  mockFindUnique.mockResolvedValue({ editorLocale: "hi", editorCountry: "IN" });
  mockUpdate.mockResolvedValue({});
});

describe("GET", () => {
  it("403s a non-editor BEFORE reading anything", async () => {
    mockRequireEditor.mockResolvedValue({
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });

    const res = await GET(new Request(URL_));
    expect(res.status).toBe(403);
    expect(mockFindUnique).not.toHaveBeenCalled();
  });

  it("reads the SESSION's editor, never a user id from the request", async () => {
    const res = await GET(new Request(`${URL_}?userId=someone-else`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ locale: "hi", country: "IN" });
    expect(mockFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "ed1" } }),
    );
  });

  it("returns null, not English, for an editor who never chose", async () => {
    // The two are different facts and stay distinguishable on the wire. The
    // client is what resolves null to English.
    mockFindUnique.mockResolvedValue({ editorLocale: null, editorCountry: null });
    const res = await GET(new Request(URL_));
    expect(await res.json()).toEqual({ locale: null, country: null });
  });

  it("does not hand back a retired or corrupted column value", async () => {
    mockFindUnique.mockResolvedValue({
      editorLocale: "klingon",
      editorCountry: "ZZ",
    });
    const res = await GET(new Request(URL_));
    expect(await res.json()).toEqual({ locale: null, country: null });
  });
});

describe("PATCH", () => {
  it("403s a non-editor BEFORE writing anything", async () => {
    mockRequireEditor.mockResolvedValue({
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });

    const res = await PATCH(patchReq({ locale: "ur" }));
    expect(res.status).toBe(403);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("saves a supported language against the session's editor", async () => {
    const res = await PATCH(patchReq({ locale: "ur" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ locale: "ur" });
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "ed1" },
      data: { editorLocale: "ur" },
    });
  });

  it.each([["klingon"], [""], [null], [7], ["hi-IN"]])(
    "400s %p instead of persisting it",
    async (locale) => {
      const res = await PATCH(patchReq({ locale }));
      expect(res.status).toBe(400);
      expect(mockUpdate).not.toHaveBeenCalled();
    },
  );

  it("400s a body that is not JSON at all", async () => {
    const res = await PATCH(
      new Request(URL_, { method: "PATCH", body: "not json" }),
    );
    expect(res.status).toBe(400);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("⛔ NEVER writes the country, even when one is posted", async () => {
    // Country is asked once, on the application. If settings could rewrite it,
    // a stale country would silently re-seed a language the editor had already
    // changed on purpose.
    const res = await PATCH(patchReq({ locale: "id", country: "US" }));
    expect(res.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "ed1" },
      data: { editorLocale: "id" },
    });
  });
});
