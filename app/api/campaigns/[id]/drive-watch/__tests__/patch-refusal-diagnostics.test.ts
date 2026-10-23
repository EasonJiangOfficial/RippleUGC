/**
 * PATCH /api/campaigns/[id]/drive-watch — every refusal is IDENTIFIABLE.
 *
 * PRODUCTION BUG (2026-08): a user pressed "Resume" on the Drive auto-post
 * toggle and got "Failed to update status." The client swallowed everything
 * (fixed in components/posts/DriveAutoPostSettings.tsx) — but the server was
 * no better: ten distinct refusal paths, none of which logged a single line.
 * With no log and no code, "which one did this user hit?" was unanswerable.
 *
 * These cases pin the contract that makes it answerable:
 *   1. EVERY refusal carries a machine-readable `code` in the body, and the
 *      set of codes is derived from the route's own behaviour, not hand-listed.
 *   2. EVERY refusal writes exactly one server log line naming a PRECISE
 *      `reason` and the campaign id.
 *   3. The two neutral 404s (ownership miss / org-root program campaign) stay
 *      BYTE-IDENTICAL in the response — they may differ ONLY in the
 *      server-side reason. A differing `code` would rebuild the enumeration
 *      oracle the neutral 404 exists to prevent.
 *   4. The plan gate (403), which builds its own response and cannot carry a
 *      code, still logs.
 *   5. A SUCCESSFUL patch logs nothing and gains no `code`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { requireProUserMock, prismaMock, verifyDriveFoldersMock } = vi.hoisted(() => ({
  requireProUserMock: vi.fn(),
  verifyDriveFoldersMock: vi.fn(),
  prismaMock: {
    campaign: { findFirst: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    driveWatchFolder: {
      findMany: vi.fn(), findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}));

vi.mock("@/lib/plan", () => ({ requireSoftwareFeatureUser: requireProUserMock }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/drive/watch-folder-validation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/drive/watch-folder-validation")>();
  return { ...actual, verifyDriveFolders: verifyDriveFoldersMock };
});

import { PATCH } from "@/app/api/campaigns/[id]/drive-watch/route";

const USER_ID = "user-1";
const CAMPAIGN_ID = "camp-1";
const params = Promise.resolve({ id: CAMPAIGN_ID });

function patchReq(body: unknown): NextRequest {
  return new NextRequest(
    `http://localhost/api/campaigns/${CAMPAIGN_ID}/drive-watch`,
    {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    },
  );
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "wf-1",
    userId: USER_ID,
    campaignId: CAMPAIGN_ID,
    folderId: "legit-folder-id",
    folderName: "Client Videos",
    rawFolderId: null,
    rawFolderName: null,
    readyFolderId: null,
    readyFolderName: null,
    lastCheckedAt: null,
    isActive: false,
    scheduleInterval: null,
    scheduleStartTime: null,
    customTimes: null,
    timezone: null,
    autoApprove: true,
    postToAccountIds: [],
    driveAccessToken: "enc-a",
    driveRefreshToken: "enc-r",
    driveTokenExpiry: new Date(Date.now() + 3_600_000),
    youtubePrivacy: null,
    youtubeCategoryId: null,
    youtubeMadeForKids: null,
    tiktokPrivacyLevel: null,
    tiktokAllowComment: true,
    tiktokAllowDuet: false,
    tiktokAllowStitch: false,
    tiktokIsBrandOrganic: false,
    tiktokIsBrandedContent: false,
    igTrialReelType: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.driveWatchFolder.findMany.mockImplementation(async (args) => {
    const folder = await prismaMock.driveWatchFolder.findUnique(args);
    return folder ? [folder] : [];
  });
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  requireProUserMock.mockResolvedValue({ userId: USER_ID, error: null });
  prismaMock.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN_ID,
    userId: USER_ID,
    brandId: null,
    archivedAt: null,
  });
  prismaMock.driveWatchFolder.findUnique.mockResolvedValue(row());
  prismaMock.connectedAccount.findMany.mockImplementation(
    async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({ id, userId: USER_ID })),
  );
  verifyDriveFoldersMock.mockResolvedValue({
    ok: true,
    warning: null,
    verified: false,
  });
});

afterEach(() => {
  warnSpy.mockRestore();
});

/** The single `[drive-watch PATCH <id>] refused ...` line, or null. */
function refusalLog(): string | null {
  const lines = (warnSpy.mock.calls as unknown[][])
    .map((c) => String(c[0]))
    .filter((l: string) => l.includes(`[drive-watch PATCH ${CAMPAIGN_ID}] refused`));
  expect(lines.length).toBeLessThanOrEqual(1);
  return lines[0] ?? null;
}

/**
 * Drive one refusal path end to end. Returns the status, body and the single
 * log line, so each case asserts the SAME three-part contract.
 */
async function drive(arrange: () => void, body: unknown) {
  // Each drive() is its own observation window — a case that runs two of them
  // (the neutral-404 comparison) must not see the first one's log line.
  warnSpy.mockClear();
  arrange();
  const res = await PATCH(patchReq(body), { params });
  return { status: res.status, body: await res.json(), log: refusalLog() };
}

// Every refusal path the PATCH handler can take, and the code + server-side
// reason each must produce. Adding a refusal to the route without adding it
// here leaves it uncovered; adding one here that the route does not produce
// fails immediately.
const PATHS = [
  {
    name: "ownership miss → neutral 404",
    arrange: () => prismaMock.campaign.findFirst.mockResolvedValue(null),
    body: { isActive: true },
    status: 404,
    code: "campaign_not_found",
    reason: "ownership_miss",
  },
  {
    name: "org-root program campaign → the SAME neutral 404",
    arrange: () =>
      prismaMock.campaign.findFirst.mockResolvedValue({
        id: CAMPAIGN_ID,
        userId: USER_ID,
        brandId: USER_ID,
        archivedAt: null,
      }),
    body: { isActive: true },
    status: 404,
    code: "campaign_not_found",
    reason: "org_root_campaign",
  },
  {
    name: "no watch-folder row",
    arrange: () => prismaMock.driveWatchFolder.findUnique.mockResolvedValue(null),
    body: { isActive: true },
    status: 404,
    code: "watch_folder_missing",
    reason: "no_watch_folder_row",
  },
  {
    name: "schema rejection",
    arrange: () => {},
    body: { isActive: "yes-please" },
    status: 400,
    code: "invalid_input",
    reason: "schema_rejected",
  },
  {
    name: "THE TOGGLE BUG: activate a row with no usable folder",
    arrange: () =>
      prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
        row({ folderId: "" }),
      ),
    body: { isActive: true },
    status: 400,
    code: "folder_not_selected",
    reason: "activate_without_folder",
  },
  {
    name: "foreign post target",
    arrange: () =>
      prismaMock.connectedAccount.findMany.mockResolvedValue([
        { id: "acct-foreign", userId: "someone-else" },
      ]),
    body: { postToAccountIds: ["acct-foreign"] },
    status: 422,
    code: "post_targets_rejected",
    reason: "foreign_post_target",
  },
  {
    name: "READY aliases the main folder (value came from the body)",
    arrange: () => {},
    body: { readyFolderId: "legit-folder-id" },
    status: 422,
    code: "drive_folder_invalid",
    reason: "ready_alias_in_body",
  },
  {
    name: "READY aliases the main folder ALREADY IN THE STORED ROW — bricks the bare toggle",
    arrange: () =>
      prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
        row({ readyFolderId: "legit-folder-id" }),
      ),
    body: { isActive: true },
    status: 422,
    code: "drive_folder_invalid",
    reason: "ready_alias_in_stored_row",
  },
  {
    name: "Drive itself rejects a newly-set folder id",
    arrange: () =>
      verifyDriveFoldersMock.mockResolvedValue({
        ok: false,
        fieldErrors: {
          folderId: { code: "NOT_FOUND", message: "No accessible folder" },
        },
      }),
    body: { folderId: "typo-id" },
    status: 422,
    code: "drive_folder_invalid",
    reason: "drive_rejected_folder_id",
  },
  {
    name: "credential swap mid-write",
    arrange: () => {
      verifyDriveFoldersMock.mockResolvedValue({
        ok: true,
        warning: null,
        verified: true,
      });
      prismaMock.driveWatchFolder.update.mockRejectedValue(
        Object.assign(new Error("not found"), { code: "P2025" }),
      );
    },
    body: { folderId: "new-folder-id" },
    status: 409,
    code: "drive_credentials_changed",
    reason: "credential_swap_during_write",
  },
] as const;

describe("PATCH refusals are diagnosable — code in the body, reason in the log", () => {
  it.each(PATHS)("$name", async ({ arrange, body, status, code, reason }) => {
    const out = await drive(arrange, body);

    expect(out.status).toBe(status);
    expect(out.body.code).toBe(code);
    // The human message survives untouched — the client shows it verbatim.
    expect(typeof out.body.error).toBe("string");
    expect((out.body.error as string).length).toBeGreaterThan(0);

    expect(out.log).not.toBeNull();
    expect(out.log).toContain(`reason=${reason}`);
    expect(out.log).toContain(`code=${code}`);
    expect(out.log).toContain(`status=${status}`);
    expect(out.log).toContain(`user=${USER_ID}`);
  });

  it("no two refusal paths share a server-side reason", () => {
    const reasons = PATHS.map((p) => p.reason);
    expect(new Set(reasons).size).toBe(reasons.length);
  });

  it("the log names the SUBMITTED field set — 'fields=isActive' is what identifies the toggle", async () => {
    const out = await drive(
      () =>
        prismaMock.driveWatchFolder.findUnique.mockResolvedValue(
          row({ folderId: "" }),
        ),
      { isActive: true },
    );
    expect(out.log).toContain("fields=isActive");
    // ...and the stored shape that caused it, so the row can be found.
    expect(out.log).toContain('storedFolderId=""');
    expect(out.log).toContain("storedRaw=null");
    expect(out.log).toContain("storedReady=null");
  });
});

describe("the neutral 404 stays neutral", () => {
  it("ownership miss and org-root return BYTE-IDENTICAL bodies and statuses", async () => {
    const miss = await drive(
      () => prismaMock.campaign.findFirst.mockResolvedValue(null),
      { isActive: true },
    );
    const orgRoot = await drive(
      () =>
        prismaMock.campaign.findFirst.mockResolvedValue({
          id: CAMPAIGN_ID,
          userId: USER_ID,
          brandId: USER_ID,
          archivedAt: null,
        }),
      { isActive: true },
    );

    expect(orgRoot.status).toBe(miss.status);
    expect(JSON.stringify(orgRoot.body)).toBe(JSON.stringify(miss.body));
    // The ONLY place they differ is the server-side log.
    expect(orgRoot.log).not.toBe(miss.log);
  });
});

describe("the plan gate — the most likely cause, and it used to leave no trace", () => {
  it("logs reason=plan_gate with the campaign id and passes the gate's own 403 through", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json(
        { error: "This is a Pro feature. Upgrade to access it." },
        { status: 403 },
      ),
    });

    const res = await PATCH(patchReq({ isActive: true }), { params });

    expect(res.status).toBe(403);
    // Untouched: the gate owns this body.
    expect(await res.json()).toEqual({
      error: "This is a Pro feature. Upgrade to access it.",
    });
    expect(refusalLog()).toContain("reason=plan_gate");
    expect(refusalLog()).toContain("status=403");
    // The gate never ran a DB query for the campaign — the log is the ONLY
    // record that this user, on this campaign, was refused.
    expect(prismaMock.campaign.findFirst).not.toHaveBeenCalled();
  });
});

describe("success is silent", () => {
  it("a legitimate resume writes no refusal log and adds no code to the payload", async () => {
    prismaMock.driveWatchFolder.findUnique.mockResolvedValue(row());
    prismaMock.driveWatchFolder.update.mockResolvedValue(row({ isActive: true }));

    const res = await PATCH(patchReq({ isActive: true }), { params });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isActive).toBe(true);
    expect(body.code).toBeUndefined();
    expect(refusalLog()).toBeNull();
  });
});
