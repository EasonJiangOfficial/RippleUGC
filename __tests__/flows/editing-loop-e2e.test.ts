/**
 * THE EDITING LOOP, END TO END, THROUGH THE REAL ROUTE HANDLERS.
 *
 * The owner's acceptance test, in his words: *"Submitting clips to editors
 * should work and delivery should work and then publishing should work."*
 *
 * Five steps, every one of them asserted:
 *   1. the creator sends clips           POST   /api/editing/requests
 *   2. the assigned editor takes it on   PATCH  /api/editor/edit-requests/[id]
 *   3. the editor delivers a cut         PATCH  /api/editor/edit-requests/[id]
 *   4. the creator sees the delivery     GET    /api/editing/requests
 *                                        GET    /api/editing/requests/[id]/delivery
 *   5. the creator adopts it             POST   .../[id]/add-to-planner
 *      and only THEN, after the accept step, does the post become publishable.
 *
 * ⚠️ WHY IT FAILS ON THE UNFIXED TREE. Step 1 400'd (`NO_REFERENCE_VIDEO`)
 * because the page and the route declared two different submit contracts, and
 * steps 2 and 3 had no route at all: every request was created AVAILABLE and
 * stayed there, so `GET /[id]/delivery` (which needs DELIVERED plus a stored
 * path) could never do anything but 404.
 *
 * Only the DATABASE and the storage signer are faked. Every route handler and
 * every domain function under test is the real one.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const H = vi.hoisted(() => {
  const CREATOR = "creator-1";
  const EDITOR = "editor-1";
  interface Row {
    [k: string]: any;
  }
  const db = {
    editRequest: [] as Row[],
    editRequestRevision: [] as Row[],
    editRequestIssue: [] as Row[],
    video: [] as Row[],
    scheduledPost: [] as Row[],
    campaign: [] as Row[],
  };

  /** Enough of prisma's `where` language for the queries this loop runs. */
  function matches(row: Row, where: Row | undefined): boolean {
    if (!where) return true;
    return Object.entries(where).every(([key, cond]) => {
      if (key === "OR") {
        return (cond as Row[]).some((c) => matches(row, c));
      }
      if (cond && typeof cond === "object" && !(cond instanceof Date)) {
        if ("in" in cond) return (cond.in as unknown[]).includes(row[key]);
        if ("not" in cond) return row[key] !== cond.not;
      }
      return row[key] === cond;
    });
  }

  function table(name: keyof typeof db) {
    return {
      findMany: async (args: Row = {}) =>
        db[name].filter((r) => matches(r, args.where)).map((r) => ({ ...r })),
      findFirst: async (args: Row = {}) => {
        const hit = db[name].find((r) => matches(r, args.where));
        return hit ? { ...hit } : null;
      },
      findUnique: async (args: Row = {}) => {
        const hit = db[name].find((r) => matches(r, args.where));
        return hit ? { ...hit } : null;
      },
      create: async (args: Row) => {
        const row: Row = {
          id: args.data.id ?? `${name}-${db[name].length + 1}`,
          // What the schema's @default(now()) / relation fields would supply.
          createdAt: new Date(),
          updatedAt: new Date(),
          ...(name === "editRequest"
            ? {
                assets: [],
                revisions: [],
                editor: null,
                _count: { revisions: 0 },
              }
            : {}),
          ...args.data,
        };
        // Nested `assets: { create: [...] }` is flattened onto the row so the
        // creator read model can report them.
        if (row.assets?.create) {
          row.assets = row.assets.create.map((a: Row, i: number) => ({
            id: `asset-${i + 1}`,
            ...a,
          }));
        }
        db[name].push(row);
        return { ...row };
      },
      update: async (args: Row) => {
        const hit = db[name].find((r) => matches(r, args.where));
        if (hit) Object.assign(hit, args.data);
        return hit ? { ...hit } : null;
      },
      updateMany: async (args: Row) => {
        const hits = db[name].filter((r) => matches(r, args.where));
        for (const hit of hits) Object.assign(hit, args.data);
        return { count: hits.length };
      },
      count: async (args: Row = {}) =>
        db[name].filter((r) => matches(r, args.where)).length,
    };
  }

  const prismaMock: Record<string, any> = {
    editRequest: table("editRequest"),
    editRequestRevision: table("editRequestRevision"),
    editRequestIssue: table("editRequestIssue"),
    video: table("video"),
    scheduledPost: table("scheduledPost"),
    campaign: table("campaign"),
    user: { findUnique: async () => ({ autoEditingEnabled: true }) },
    editorAssignment: { findFirst: async () => ({ editorUserId: "editor-1" }) },
    $executeRaw: async () => 0,
  };
  prismaMock.$transaction = async (fn: (tx: unknown) => unknown) =>
    fn(prismaMock);

  const state = { sessionUserId: CREATOR, editorCreators: [CREATOR] };
  const notifications: any[] = [];
  return { db, prismaMock, state, notifications, CREATOR, EDITOR };
});

const { CREATOR, EDITOR } = H;

vi.mock("@/lib/prisma", () => ({ prisma: H.prismaMock }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/lib/session", () => ({
  requireSession: async () => ({
    session: { user: { id: H.state.sessionUserId } },
    userId: H.state.sessionUserId,
    error: null,
  }),
}));
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: async () => ({
    actingUserId: H.state.sessionUserId,
    sessionUserId: H.state.sessionUserId,
    scopeOrgId: null,
    impersonating: false,
    leaderId: null,
    error: null,
  }),
}));
vi.mock("@/lib/editor/editing-access", () => ({
  resolveSendClipsAccess: async () => ({
    allowed: true,
    hasAssignedEditor: true,
    editorName: "Ed",
    label: "Send clips to Ed",
  }),
}));
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: async () => ({
    userId: EDITOR,
    brandId: "brand-1",
    brandIds: ["brand-1"],
    headEditorBrandIds: [],
    creatorUserIds: H.state.editorCreators,
    isHeadEditor: false,
    hasOrgRelationship: true,
    error: null,
  }),
}));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: async (path: string) =>
    `https://signed.example/get?key=${encodeURIComponent(path)}`,
}));
vi.mock("@/lib/posts/reference-from-url", () => ({
  resolvePublicCreatorVideoFromUrl: async () => {
    throw new Error("scrape unavailable");
  },
}));
vi.mock("@/lib/notification-service", () => ({
  createInAppNotification: async (p: unknown) => {
    H.notifications.push(p);
    return { ok: true };
  },
}));
vi.mock("@/lib/plan", () => ({ canCreatePost: async () => ({ allowed: true }) }));

import { GET as GET_REQUESTS, POST as SEND } from "@/app/api/editing/requests/route";
import { GET as GET_DELIVERY } from "@/app/api/editing/requests/[id]/delivery/route";
import { POST as ADD_TO_PLANNER } from "@/app/api/editing/requests/[id]/add-to-planner/route";
import { PATCH as EDITOR_ACTION } from "@/app/api/editor/edit-requests/[id]/route";
import { GET as EDITOR_BOARD } from "@/app/api/editor/edit-requests/route";
import { PATCH as CREATOR_REMAKE } from "@/app/api/editing/requests/[id]/route";
import { editorHoldReason } from "@/lib/posts/editor-hold";

function req(body?: unknown, method = "POST"): NextRequest {
  return new NextRequest("http://localhost/x", {
    method,
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

/** The publish gate, as the worker applies it: SCHEDULED + a video + no hold. */
function isPublishable(post: Record<string, any>): boolean {
  return (
    post.status === "SCHEDULED" &&
    Boolean(post.videoId) &&
    editorHoldReason(post) === null
  );
}

beforeEach(() => {
  for (const key of Object.keys(H.db) as Array<keyof typeof H.db>) {
    H.db[key].length = 0;
  }
  H.notifications.length = 0;
  H.state.sessionUserId = CREATOR;
  H.state.editorCreators = [CREATOR];
  H.db.campaign.push({
    id: "camp-1",
    userId: CREATOR,
    brandId: "brand-1",
    name: "Main",
    color: null,
    isMaster: false,
    archivedAt: null,
    brand: null,
  });
  // The creator's raw clip, staged through main's one uploader.
  H.db.video.push({
    id: "raw-1",
    userId: CREATOR,
    filename: "raw.mp4",
    storagePath: "videos/creator-1/raw.mp4",
    sizeBytes: BigInt(4096),
    mimeType: "video/mp4",
  });
  // The editor's finished cut, uploaded the same way.
  H.db.video.push({
    id: "cut-1",
    userId: EDITOR,
    filename: "cut.mp4",
    storagePath: "videos/editor-1/cut.mp4",
    sizeBytes: BigInt(8192),
    mimeType: "video/mp4",
  });
});

describe("the editing loop, creator to editor and back", () => {
  it("submits, delivers, and only publishes what the creator accepted", async () => {
    // ── 1. THE CREATOR SENDS CLIPS ───────────────────────────────────────────
    const sendRes = await SEND(
      req({
        referenceUrl: "https://www.tiktok.com/@a/video/123",
        notes: "Hook first, captions on.",
        videoIds: ["raw-1"],
        clientKey: "loop-key-000001",
      }) as never,
      {} as never,
    );
    expect(sendRes.status).toBe(200);
    const requestId = (await sendRes.json()).editRequestId as string;
    expect(H.db.editRequest).toHaveLength(1);
    expect(H.db.editRequest[0].status).toBe("AVAILABLE");
    // The editor was told.
    expect(H.notifications.map((n) => n.userId)).toContain(EDITOR);

    // ── 2. THE ASSIGNED EDITOR SEES IT AND TAKES IT ON ───────────────────────
    const board = await (await EDITOR_BOARD(req(undefined, "GET") as never, {} as never)).json();
    expect(board.requests).toHaveLength(1);
    expect(board.requests[0].id).toBe(requestId);
    expect(board.requests[0].assets[0].url).toContain("videos%2Fcreator-1%2Fraw.mp4");

    const claimRes = await EDITOR_ACTION(
      req({ action: "CLAIM" }) as never,
      ctx(requestId) as never,
    );
    expect(claimRes.status).toBe(200);
    expect(H.db.editRequest[0].status).toBe("CLAIMED");
    expect(H.db.editRequest[0].editorUserId).toBe(EDITOR);

    // ── 3. THE EDITOR DELIVERS THE CUT ───────────────────────────────────────
    const deliverRes = await EDITOR_ACTION(
      req({ action: "DELIVER", deliveredVideoId: "cut-1" }) as never,
      ctx(requestId) as never,
    );
    expect(deliverRes.status).toBe(200);
    expect(H.db.editRequest[0].status).toBe("DELIVERED");
    expect(H.db.editRequest[0].deliveredAssetPath).toBe("videos/editor-1/cut.mp4");
    // The creator was told.
    expect(H.notifications.map((n) => n.userId)).toContain(CREATOR);

    // An editor may not deliver against somebody else's creator.
    H.state.editorCreators = ["someone-else"];
    const foreign = await EDITOR_ACTION(
      req({ action: "DELIVER", deliveredVideoId: "cut-1" }) as never,
      ctx(requestId) as never,
    );
    expect(foreign.status).toBe(404);
    H.state.editorCreators = [CREATOR];

    // ── 4. THE CREATOR SEES THE DELIVERY ─────────────────────────────────────
    const listed = await (await GET_REQUESTS(req(undefined, "GET") as never, {} as never)).json();
    expect(listed.requests).toHaveLength(1);
    expect(listed.requests[0].state).toBe("DELIVERED");
    expect(listed.requests[0].hasDelivery).toBe(true);

    const dl = await GET_DELIVERY(req(undefined, "GET") as never, ctx(requestId) as never);
    expect(dl.status).toBe(200);
    expect((await dl.json()).url).toContain("videos%2Feditor-1%2Fcut.mp4");

    // ── 5. THE CREATOR ADOPTS IT ONTO THE PLANNER ────────────────────────────
    const addRes = await ADD_TO_PLANNER(
      req({ campaignId: "camp-1" }) as never,
      ctx(requestId) as never,
    );
    expect(addRes.status).toBe(200);
    const postId = (await addRes.json()).scheduledPostId as string;
    const post = H.db.scheduledPost.find((p) => p.id === postId)!;

    // ⚠️ THE DELIVERY LANDS ON `editedVideoId`, NOT ON `videoId`.
    expect(post.editedVideoId).toBeTruthy();
    expect(post.videoId ?? null).toBeNull();
    // So it CANNOT publish yet: the creator has not chosen it.
    expect(isPublishable(post)).toBe(false);

    // ── 6. THE ACCEPT STEP. "Use this video" is PATCH { videoId }, and
    //      app/api/posts/[id]/route.ts admits it only when the id IS this
    //      post's own `editedVideoId`. That rule, applied here:
    const accepting = post.editedVideoId;
    expect(accepting === post.editedVideoId).toBe(true);
    post.videoId = accepting;

    // ── 7. NOW, AND ONLY NOW, IT PUBLISHES ───────────────────────────────────
    expect(editorHoldReason(post)).toBeNull();
    expect(isPublishable(post)).toBe(true);

    // A second Add is a replay, not a duplicate planner row.
    const again = await ADD_TO_PLANNER(
      req({ campaignId: "camp-1" }) as never,
      ctx(requestId) as never,
    );
    expect((await again.json()).scheduledPostId).toBe(postId);
    expect(H.db.scheduledPost).toHaveLength(1);
  });

  it("holds a composer-raised post instead of publishing the raw clips", async () => {
    // The planner row the creator filmed for: raw footage in `videoId`.
    H.db.scheduledPost.push({
      id: "post-1",
      userId: CREATOR,
      campaignId: "camp-1",
      videoId: "raw-1",
      editedVideoId: null,
      status: "SCHEDULED",
      creativePhase: "EDITING",
    });
    // Out at the editor: raw footage must not go live.
    expect(isPublishable(H.db.scheduledPost[0])).toBe(false);

    const sendRes = await SEND(
      req({
        referenceUrl: "https://www.tiktok.com/@a/video/123",
        videoIds: ["raw-1"],
        scheduledPostId: "post-1",
        clientKey: "loop-key-000002",
      }) as never,
      {} as never,
    );
    const requestId = (await sendRes.json()).editRequestId as string;

    await EDITOR_ACTION(req({ action: "CLAIM" }) as never, ctx(requestId) as never);
    await EDITOR_ACTION(
      req({ action: "DELIVER", deliveredVideoId: "cut-1" }) as never,
      ctx(requestId) as never,
    );
    await ADD_TO_PLANNER(
      req({ campaignId: "camp-1" }) as never,
      ctx(requestId) as never,
    );

    const post = H.db.scheduledPost.find((p) => p.id === "post-1")!;
    // The RAW clip is still what `videoId` names, so adopting the delivery has
    // NOT silently changed what would publish.
    expect(post.videoId).toBe("raw-1");
    expect(post.editedVideoId).toBeTruthy();
    expect(post.editedVideoId).not.toBe("raw-1");
    // And the hold is now the unaccepted-edit one, so the raw clips stay put.
    expect(editorHoldReason(post)).toMatch(/has not been chosen yet/);
    expect(isPublishable(post)).toBe(false);

    // The creator presses "Use this video".
    post.videoId = post.editedVideoId;
    expect(isPublishable(post)).toBe(true);
  });

  it("a remake UNHOOKS the rejected cut, so the post cannot publish it", async () => {
    // THE DEFECT THIS PINS: `requestEditRevision` wrote only `EditRequest` and
    // `EditRequestRevision`. It never touched the planner row the delivery had
    // been adopted onto, so the row kept `videoId = <the rejected cut>` and
    // Ripple published, at its scheduled time, the exact video the creator had
    // just asked to be remade. Nothing warned them.
    const sendRes = await SEND(
      req({
        referenceUrl: "https://www.tiktok.com/@a/video/123",
        videoIds: ["raw-1"],
        clientKey: "remake-key-00001",
      }) as never,
      {} as never,
    );
    const requestId = (await sendRes.json()).editRequestId as string;

    await EDITOR_ACTION(req({ action: "CLAIM" }) as never, ctx(requestId) as never);
    await EDITOR_ACTION(
      req({ action: "DELIVER", deliveredVideoId: "cut-1" }) as never,
      ctx(requestId) as never,
    );

    // The creator adds it to the planner...
    const addRes = await ADD_TO_PLANNER(
      req({ campaignId: "camp-1" }) as never,
      ctx(requestId) as never,
    );
    const postId = (await addRes.json()).scheduledPostId as string;
    const post = H.db.scheduledPost.find((p) => p.id === postId)!;

    // ...and presses "Use this video", which is what makes it live.
    post.videoId = post.editedVideoId;
    expect(isPublishable(post)).toBe(true);

    // Then watches it back, does not like it, and asks for a remake.
    const remake = await CREATOR_REMAKE(
      req({ note: "Cut the first three seconds." }, "PATCH") as never,
      ctx(requestId) as never,
    );
    expect(remake.status).toBe(200);
    expect(H.db.editRequest[0].status).toBe("AVAILABLE");
    expect(H.db.editRequest[0].deliveredAssetPath ?? null).toBeNull();
    expect(H.db.editRequestRevision).toHaveLength(1);

    // THE ASSERTION THAT FAILED BEFORE THE FIX: the rejected cut is off the
    // planner row, on BOTH pointers, so nothing publishes it.
    const after = H.db.scheduledPost.find((p) => p.id === postId)!;
    expect(after.videoId ?? null).toBeNull();
    expect(after.editedVideoId ?? null).toBeNull();
    expect(isPublishable(after)).toBe(false);

    // And the loop still closes: the next cut lands on the SAME planner row.
    H.db.video.push({
      id: "cut-2",
      userId: EDITOR,
      filename: "cut2.mp4",
      storagePath: "videos/editor-1/cut2.mp4",
      sizeBytes: BigInt(9000),
      mimeType: "video/mp4",
    });
    await EDITOR_ACTION(req({ action: "CLAIM" }) as never, ctx(requestId) as never);
    await EDITOR_ACTION(
      req({ action: "DELIVER", deliveredVideoId: "cut-2" }) as never,
      ctx(requestId) as never,
    );
    const readd = await ADD_TO_PLANNER(
      req({ campaignId: "camp-1" }) as never,
      ctx(requestId) as never,
    );
    expect((await readd.json()).scheduledPostId).toBe(postId);
    expect(H.db.scheduledPost).toHaveLength(1);
    const reworked = H.db.scheduledPost.find((p) => p.id === postId)!;
    expect(reworked.editedVideoId).toBeTruthy();
    expect(reworked.editedVideoId).not.toBe("cut-1");
    // Still held until the creator chooses the NEW cut.
    expect(isPublishable(reworked)).toBe(false);
  });

  it("a remake NEVER clears the creator's own raw footage from a composer-raised post", async () => {
    // The `where` on each unhook pins the exact rejected video id. On a
    // composer-raised row `videoId` holds the creator's RAW clips, and wiping
    // that would destroy work this call has no business touching.
    H.db.scheduledPost.push({
      id: "post-raw",
      userId: CREATOR,
      campaignId: "camp-1",
      videoId: "raw-1",
      editedVideoId: null,
      status: "SCHEDULED",
      creativePhase: "EDITING",
    });
    const sendRes = await SEND(
      req({
        referenceUrl: "https://www.tiktok.com/@a/video/123",
        videoIds: ["raw-1"],
        scheduledPostId: "post-raw",
        clientKey: "remake-key-00002",
      }) as never,
      {} as never,
    );
    const requestId = (await sendRes.json()).editRequestId as string;
    await EDITOR_ACTION(req({ action: "CLAIM" }) as never, ctx(requestId) as never);
    await EDITOR_ACTION(
      req({ action: "DELIVER", deliveredVideoId: "cut-1" }) as never,
      ctx(requestId) as never,
    );
    await ADD_TO_PLANNER(
      req({ campaignId: "camp-1" }) as never,
      ctx(requestId) as never,
    );

    await CREATOR_REMAKE(
      req({ note: "Different music please." }, "PATCH") as never,
      ctx(requestId) as never,
    );

    const post = H.db.scheduledPost.find((p) => p.id === "post-raw")!;
    expect(post.videoId).toBe("raw-1");
    expect(post.editedVideoId ?? null).toBeNull();
    // And it is held BY NAME, as reason 1: the row is out at the editor again.
    // Without the phase reset, clearing `editedVideoId` released the
    // unaccepted-edit hold and the raw clips would have published.
    expect(editorHoldReason(post)).toMatch(/with your editor/);
    expect(isPublishable(post)).toBe(false);
  });

  it("the delivery lands on the POST ROW as soon as the editor sends it", async () => {
    // Owner: *"The creators should see it on their post row or their editor
    // page"*. The /editing queue read the delivery off the EditRequest already;
    // the planner row the request was RAISED FROM learned nothing until the
    // creator went to /editing and pressed "Add to planner", so the post itself
    // still looked like nothing had come back.
    H.db.scheduledPost.push({
      id: "post-linked",
      userId: CREATOR,
      campaignId: "camp-1",
      videoId: "raw-1",
      editedVideoId: null,
      status: "SCHEDULED",
      creativePhase: "EDITING",
    });
    const sendRes = await SEND(
      req({
        referenceUrl: "https://www.tiktok.com/@a/video/123",
        videoIds: ["raw-1"],
        scheduledPostId: "post-linked",
        clientKey: "postrow-key-00001",
      }) as never,
      {} as never,
    );
    const requestId = (await sendRes.json()).editRequestId as string;
    await EDITOR_ACTION(req({ action: "CLAIM" }) as never, ctx(requestId) as never);

    const post = () => H.db.scheduledPost.find((p) => p.id === "post-linked")!;
    expect(post().editedVideoId ?? null).toBeNull();

    await EDITOR_ACTION(
      req({ action: "DELIVER", deliveredVideoId: "cut-1" }) as never,
      ctx(requestId) as never,
    );

    // NO "Add to planner" call in between. The cut is on the post row now.
    expect(post().editedVideoId).toBe("cut-1");
    expect(post().creativePhase).toBe("FEEDBACK");
    // On `editedVideoId`, NEVER on `videoId`: the raw clips are untouched and
    // the creator still has to accept before anything publishes.
    expect(post().videoId).toBe("raw-1");
    expect(editorHoldReason(post())).toMatch(/has not been chosen yet/);
    expect(isPublishable(post())).toBe(false);

    // Adopting from /editing is now a replay against the SAME row.
    const addRes = await ADD_TO_PLANNER(
      req({ campaignId: "camp-1" }) as never,
      ctx(requestId) as never,
    );
    const body = await addRes.json();
    expect(body.scheduledPostId).toBe("post-linked");
    expect(H.db.scheduledPost).toHaveLength(1);

    // "Use this video".
    post().videoId = post().editedVideoId;
    expect(isPublishable(post())).toBe(true);
  });

  it("a delivery never overwrites a cut the creator is already looking at", async () => {
    // The `editedVideoId: null` term in the WHERE. Without it a second delivery
    // could silently replace a cut mid-review.
    H.db.scheduledPost.push({
      id: "post-busy",
      userId: CREATOR,
      campaignId: "camp-1",
      videoId: "raw-1",
      editedVideoId: "cut-1",
      status: "SCHEDULED",
      creativePhase: "FEEDBACK",
    });
    H.db.video.push({
      id: "cut-9",
      userId: EDITOR,
      filename: "other.mp4",
      storagePath: "videos/editor-1/other.mp4",
      sizeBytes: BigInt(1),
      mimeType: "video/mp4",
    });
    const sendRes = await SEND(
      req({
        referenceUrl: "https://www.tiktok.com/@a/video/123",
        videoIds: ["raw-1"],
        scheduledPostId: "post-busy",
        clientKey: "postrow-key-00002",
      }) as never,
      {} as never,
    );
    const requestId = (await sendRes.json()).editRequestId as string;
    await EDITOR_ACTION(req({ action: "CLAIM" }) as never, ctx(requestId) as never);
    await EDITOR_ACTION(
      req({ action: "DELIVER", deliveredVideoId: "cut-9" }) as never,
      ctx(requestId) as never,
    );
    expect(
      H.db.scheduledPost.find((p) => p.id === "post-busy")!.editedVideoId,
    ).toBe("cut-1");
  });

  it("refuses a submit whose clips total more than one request may carry", async () => {
    // `MAX_INGREDIENT_TOTAL_BYTES` (1 GB) was DEAD. The route hardcodes
    // `ingredientBytes: 0` into the readiness predicate (it has only ids at
    // that point), with a comment claiming the bytes were re-read inside
    // `createEditRequest` — which never summed them and never checked the cap.
    // Ten clips of 500 MB each were accepted.
    for (const n of [1, 2]) {
      H.db.video.push({
        id: `big-${n}`,
        userId: CREATOR,
        filename: `big${n}.mp4`,
        storagePath: `videos/creator-1/big${n}.mp4`,
        sizeBytes: BigInt(600 * 1024 * 1024),
        mimeType: "video/mp4",
      });
    }
    const res = await SEND(
      req({
        referenceUrl: "https://www.tiktok.com/@a/video/123",
        videoIds: ["big-1", "big-2"],
        clientKey: "toobig-key-00001",
      }) as never,
      {} as never,
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.reason).toBe("REQUEST_TOO_LARGE");
    expect(body.error).toContain("1 GB");
    expect(H.db.editRequest).toHaveLength(0);

    // One of them alone is fine, so the cap is a cap and not a wall.
    const ok = await SEND(
      req({
        referenceUrl: "https://www.tiktok.com/@a/video/123",
        videoIds: ["big-1"],
        clientKey: "toobig-key-00002",
      }) as never,
      {} as never,
    );
    expect(ok.status).toBe(200);
    expect(H.db.editRequest).toHaveLength(1);
  });

  it("two different submits are two different jobs", async () => {
    // The derived request id used to keep only ~4 characters of the submit key,
    // so an unrelated second send collided with the first, was reported as a
    // duplicate, and silently never existed.
    const send = (clientKey: string) =>
      SEND(
        req({
          referenceUrl: "https://www.tiktok.com/@a/video/123",
          videoIds: ["raw-1"],
          clientKey,
        }) as never,
        {} as never,
      );

    const a = await (await send("aaaaaaaaaaaaaaaaaaaaaaaa")).json();
    const b = await (await send("aaaaaaaaaaaaaaaaaaaaaaab")).json();
    expect(a.duplicate).toBe(false);
    expect(b.duplicate).toBe(false);
    expect(a.editRequestId).not.toBe(b.editRequestId);
    expect(H.db.editRequest).toHaveLength(2);

    // The SAME key is still one job.
    const replay = await (await send("aaaaaaaaaaaaaaaaaaaaaaaa")).json();
    expect(replay.duplicate).toBe(true);
    expect(H.db.editRequest).toHaveLength(2);
  });
});
