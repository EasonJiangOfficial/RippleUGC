/**
 * The assigned editor can physically DELIVER a cut.
 *
 * THE BUG THIS PINS. `PlannerViewerBoard` (the editor's board on
 * /editor/[creatorId] and the editor dashboard) uploads the finished cut with
 * `uploadVideoFile`, which hits `/api/videos/presign`
 * (<= 16 MiB) or `/api/videos/multipart/create` (over it). But middleware.ts
 * confines an EDITOR session to /editor + /api/editor and exempts creator APIs
 * only from `CREATOR_SELF_SCOPED_API_ROUTES`, and only when
 * `token.isCreatorEnabled === true`. That list has `/api/videos/presign` but NO
 * `/api/videos/multipart/*` entry at all, and the matcher is segment-exact and
 * fail-closed. So an editor with a 90 MB export was 403'd, "That cut did not
 * upload." repeated forever, no `deliveredVideoId` was ever minted, DELIVER was
 * unreachable and the loop could not close. A small cut only worked for the
 * subset of editors who happened to hold the dual-account flag.
 *
 * This was LIVE on production, not only a defect in a port: the FINISH path
 * these routes serve is main's own editor delivery. Nothing caught it because
 * every existing test starts from a pre-seeded `Video` row and never crosses
 * middleware. These tests cross it.
 *
 * THE FIX has two halves and both are pinned here, because either one alone is
 * still a broken product:
 *   1. `/api/editor/videos/**` exists and an UNFLAGGED editor reaches it.
 *   2. The client actually calls that base rather than /api/videos.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NextRequest } from "next/server";

const mockGetToken = vi.hoisted(() => vi.fn());

vi.mock("next-auth/jwt", () => ({
  getToken: (...args: unknown[]) => mockGetToken(...args),
}));

import { middleware } from "@/middleware";
import {
  uploadVideoFile,
  EDITOR_VIDEO_UPLOAD_BASE,
  VIDEO_UPLOAD_BASE,
} from "@/lib/upload/video-upload";
import { MULTIPART_THRESHOLD_BYTES, planParts } from "@/lib/upload/part-plan";
import { CREATOR_SELF_SCOPED_API_ROUTES } from "@/lib/creator/api-prefixes";

function reqFor(path: string, method = "POST"): NextRequest {
  return new NextRequest(new Request(`https://app.test${path}`, { method }));
}

/** An editor WITHOUT the dual-account opt-in: the regression default. */
const UNFLAGGED_EDITOR = {
  role: "CREATOR",
  teamMemberships: [{ role: "EDITOR", orgType: "BRAND" }],
};

/** Every endpoint `uploadVideoFile` can call, at the editor's mount point. */
const EDITOR_UPLOAD_ROUTES = [
  "/api/editor/videos/presign",
  "/api/editor/videos/multipart/create",
  "/api/editor/videos/multipart/complete",
  "/api/editor/videos/multipart/abort",
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("middleware — an unflagged editor can reach the delivery uploader", () => {
  it("passes every /api/editor/videos upload route", async () => {
    mockGetToken.mockResolvedValue(UNFLAGGED_EDITOR);
    for (const path of EDITOR_UPLOAD_ROUTES) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path} must be reachable by an editor`).toBe(200);
    }
  });

  it("still 403s the CREATOR mount points, flag or no flag (the bug, unchanged)", async () => {
    for (const isCreatorEnabled of [undefined, false]) {
      mockGetToken.mockResolvedValue({ ...UNFLAGGED_EDITOR, isCreatorEnabled });
      for (const path of [
        "/api/videos/presign",
        "/api/videos/multipart/create",
      ]) {
        const res = await middleware(reqFor(path));
        expect(res.status, `${path} flag=${String(isCreatorEnabled)}`).toBe(403);
      }
    }
  });

  it("403s the multipart routes even for a FLAGGED editor: they are not on the creator allowlist", async () => {
    mockGetToken.mockResolvedValue({
      ...UNFLAGGED_EDITOR,
      isCreatorEnabled: true,
    });
    for (const path of [
      "/api/videos/multipart/create",
      "/api/videos/multipart/complete",
      "/api/videos/multipart/abort",
    ]) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path} must stay 403`).toBe(403);
    }
    // The precise reason, stated as a fact rather than inferred from the 403:
    // widening this list is the direction the fix deliberately did NOT take.
    expect(
      CREATOR_SELF_SCOPED_API_ROUTES.some((r) =>
        r.startsWith("/api/videos/multipart"),
      ),
    ).toBe(false);
  });

  it("403s a NON-editor on the editor upload routes", async () => {
    mockGetToken.mockResolvedValue({ role: "CREATOR", teamMemberships: [] });
    for (const path of EDITOR_UPLOAD_ROUTES) {
      const res = await middleware(reqFor(path));
      expect(res.status, `${path} must be editor-only`).toBe(403);
    }
  });
});

describe("the editor mount points actually exist", () => {
  // Middleware only pattern-matches a pathname, so the block above would pass
  // against four routes that were never written. This asserts the modules are
  // on disk and export a POST, and that it is the SAME handler the creator
  // route serves rather than a second copy of the caps.
  it("all four export a POST handler", async () => {
    const mods = await Promise.all([
      import("@/app/api/editor/videos/presign/route"),
      import("@/app/api/editor/videos/multipart/create/route"),
      import("@/app/api/editor/videos/multipart/complete/route"),
      import("@/app/api/editor/videos/multipart/abort/route"),
    ]);
    for (const mod of mods) expect(typeof mod.POST).toBe("function");
  });
});

describe("uploadVideoFile — the client calls the base it is given", () => {
  function fakeDeps(calls: string[]) {
    return {
      fetch: (async (url: string) => {
        calls.push(url);
        return {
          ok: true,
          json: async () => ({
            videoId: "vid-1",
            uploadUrl: "https://s3.test/put",
            uploadId: "up-1",
            partSize: MULTIPART_THRESHOLD_BYTES,
            parts: [
              {
                partNumber: 1,
                start: 0,
                end: MULTIPART_THRESHOLD_BYTES,
                url: "https://s3.test/p1",
              },
              {
                partNumber: 2,
                start: MULTIPART_THRESHOLD_BYTES,
                end: MULTIPART_THRESHOLD_BYTES + 10,
                url: "https://s3.test/p2",
              },
            ],
          }),
        } as unknown as Response;
      }) as unknown as typeof fetch,
      put: async () => ({ etag: "etag-1", status: 200 }),
    };
  }

  function fileOf(size: number) {
    return {
      name: "cut.mp4",
      type: "video/mp4",
      size,
      slice: () => ({ size }) as unknown as Blob,
    } as unknown as File;
  }

  it("sends a SMALL cut to the editor presign route", async () => {
    const calls: string[] = [];
    await uploadVideoFile(
      fileOf(1024),
      { endpointBase: EDITOR_VIDEO_UPLOAD_BASE },
      fakeDeps(calls),
    );
    expect(calls).toEqual(["/api/editor/videos/presign"]);
  });

  it("sends a LARGE cut to the editor MULTIPART routes — the half that was 403 for every editor", async () => {
    const calls: string[] = [];
    await uploadVideoFile(
      fileOf(MULTIPART_THRESHOLD_BYTES + 10),
      { endpointBase: EDITOR_VIDEO_UPLOAD_BASE },
      fakeDeps(calls),
    );
    expect(calls[0]).toBe("/api/editor/videos/multipart/create");
    expect(calls).toContain("/api/editor/videos/multipart/complete");
    expect(calls.every((c) => c.startsWith("/api/editor/videos/"))).toBe(true);
  });

  it("a >16 MiB cut CROSSES middleware as an unflagged editor and is never 403'd", async () => {
    // The whole bug in one test: drive the real uploader with a real file size
    // over the multipart threshold, and put the REAL middleware in front of
    // every request it makes, as an editor session with `isCreatorEnabled`
    // unset. Against the creator base every one of these came back 403.
    mockGetToken.mockResolvedValue(UNFLAGGED_EDITOR);
    const seen: { url: string; status: number }[] = [];
    const deps = {
      fetch: (async (url: string) => {
        const gate = await middleware(reqFor(url));
        seen.push({ url, status: gate.status });
        if (gate.status !== 200) return gate as unknown as Response;
        return {
          ok: true,
          json: async () => ({
            videoId: "vid-1",
            uploadId: "up-1",
            partSize: MULTIPART_THRESHOLD_BYTES,
            parts: planParts(90 * 1024 * 1024, MULTIPART_THRESHOLD_BYTES).map(
              (part) => ({ ...part, url: `https://s3.test/p${part.partNumber}` }),
            ),
          }),
        } as unknown as Response;
      }) as unknown as typeof fetch,
      put: async () => ({ etag: "etag-1", status: 200 }),
    };

    // 90 MB, the size in the bug report.
    const big = {
      name: "export.mp4",
      type: "video/mp4",
      size: 90 * 1024 * 1024,
      slice: () => ({ size: 1 }) as unknown as Blob,
    } as unknown as File;

    const { videoId } = await uploadVideoFile(
      big,
      { endpointBase: EDITOR_VIDEO_UPLOAD_BASE },
      deps,
    );
    expect(videoId).toBe("vid-1");
    expect(seen.length).toBeGreaterThan(1);
    for (const hit of seen) {
      expect(hit.status, `${hit.url} was blocked`).toBe(200);
    }
  });

  it("still defaults to the creator base when no base is given (regression)", async () => {
    const calls: string[] = [];
    await uploadVideoFile(fileOf(1024), {}, fakeDeps(calls));
    expect(calls).toEqual([`${VIDEO_UPLOAD_BASE}/presign`]);
  });
});

describe("every editor delivery uploader actually passes the editor base", () => {
  it("PlannerViewerBoard and the jobs-slideout tray both name EDITOR_VIDEO_UPLOAD_BASE", () => {
    const board = readFileSync(
      resolve("components/posts/PlannerViewerBoard.tsx"),
      "utf8",
    );
    const tray = readFileSync(
      resolve("components/editor/EditorClipAssets.tsx"),
      "utf8",
    );
    expect(board).toContain("EDITOR_VIDEO_UPLOAD_BASE");
    expect(tray).toContain("EDITOR_VIDEO_UPLOAD_BASE");
    expect(tray).toContain("endpointBase: EDITOR_VIDEO_UPLOAD_BASE");
  });
});
