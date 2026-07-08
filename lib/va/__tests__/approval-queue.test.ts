/**
 * getVaApprovalQueue — the /va/approvals read model (Ultra Inc 4, plan §3).
 *
 * FIX 1 regression: a post kicked back to editing via NEEDS_CHANGES keeps
 * status PENDING_APPROVAL but flips to creativePhase EDITING / editorState reset.
 * It MUST drop out of the queue so a VA can never approve the stale cut
 * mid-revision. Only a brand-ready cut (creativePhase FEEDBACK + editorState
 * DONE) is listed.
 *
 * The prisma boundary is faked with a REAL predicate over the WHERE clause the
 * code builds — so this fails (an EDITING/mid-edit row leaks into the list) if
 * the readiness filter is ever dropped. It is a behavioral inclusion/exclusion
 * check, not a where-shape snapshot.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface Row {
  readonly id: string;
  readonly userId: string;
  readonly status: string;
  readonly creativePhase: string;
  readonly editorState: string;
  readonly description: string | null;
  readonly scheduledAt: Date;
  readonly createdAt: Date;
  readonly vaSentToBrandAt: Date | null;
  readonly vaDecidedAt: Date | null;
  readonly user: { readonly id: string; readonly name: string | null };
  readonly campaign: {
    readonly id: string;
    readonly name: string;
    readonly brandContactNote: string | null;
    readonly brand: { readonly name: string } | null;
  } | null;
  readonly video: {
    readonly id: string;
    readonly filename: string | null;
    readonly storagePath: string | null;
  } | null;
  readonly targets: readonly {
    readonly connectedAccount: {
      readonly platform: string;
      readonly username: string | null;
    } | null;
  }[];
}

/** The subset of the prisma WHERE our fake findMany actually evaluates. */
interface QueueWhere {
  readonly status?: string;
  readonly creativePhase?: string;
  readonly editorState?: string;
  readonly userId?: { readonly in?: readonly string[] };
}

function row(overrides: Partial<Row> = {}): Row {
  return {
    id: "p-ready",
    userId: "cA",
    status: "PENDING_APPROVAL",
    creativePhase: "FEEDBACK",
    editorState: "DONE",
    description: "cut",
    scheduledAt: new Date("2026-07-10T15:00:00.000Z"),
    createdAt: new Date("2026-07-01T00:00:00.000Z"),
    vaSentToBrandAt: null,
    vaDecidedAt: null,
    user: { id: "cA", name: "Casey" },
    campaign: { id: "c1", name: "Nike", brandContactNote: null, brand: { name: "Nike" } },
    video: { id: "v1", filename: "a.mp4", storagePath: null },
    targets: [],
    ...overrides,
  };
}

// Same creator, same brand-sponsored campaign, same PENDING_APPROVAL status —
// the ONLY thing separating them is footage readiness.
const DATASET: readonly Row[] = [
  row({ id: "p-ready", creativePhase: "FEEDBACK", editorState: "DONE" }),
  row({ id: "p-editing", creativePhase: "EDITING", editorState: "NOT_STARTED" }),
  row({ id: "p-midedit", creativePhase: "FEEDBACK", editorState: "IN_PROGRESS" }),
];

function matches(where: QueueWhere, r: Row): boolean {
  if (where.status !== undefined && r.status !== where.status) return false;
  if (where.creativePhase !== undefined && r.creativePhase !== where.creativePhase) return false;
  if (where.editorState !== undefined && r.editorState !== where.editorState) return false;
  if (where.userId?.in && !where.userId.in.includes(r.userId)) return false;
  return true;
}

const mockPrisma = vi.hoisted(() => ({ scheduledPost: { findMany: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockSignedUrl = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: mockSignedUrl }));
vi.mock("@/lib/community/constants", () => ({ COMMUNITY_ORG_TYPE: "COMMUNITY" }));

import { getVaApprovalQueue } from "../approval-queue";

beforeEach(() => {
  vi.clearAllMocks();
  mockSignedUrl.mockResolvedValue("https://signed.example/x");
  mockPrisma.scheduledPost.findMany.mockImplementation(
    async (args: { where: QueueWhere }): Promise<Row[]> =>
      DATASET.filter((r) => matches(args.where, r)),
  );
});

describe("getVaApprovalQueue — FIX 1 footage-readiness filter", () => {
  it("lists ONLY the brand-ready (FEEDBACK/DONE) post; EDITING & mid-edit drop out", async () => {
    const rows = await getVaApprovalQueue(["cA"]);

    const ids = rows.map((r) => r.id);
    expect(ids).toEqual(["p-ready"]);
    // The stale/rejected cut and the mid-edit cut are NOT approvable from here.
    expect(ids).not.toContain("p-editing");
    expect(ids).not.toContain("p-midedit");
  });

  it("pins status=PENDING_APPROVAL + creativePhase=FEEDBACK + editorState=DONE in the query", async () => {
    await getVaApprovalQueue(["cA"]);

    expect(mockPrisma.scheduledPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "PENDING_APPROVAL",
          creativePhase: "FEEDBACK",
          editorState: "DONE",
          userId: { in: ["cA"] },
        }),
      }),
    );
  });

  it("empty assignment scope → [] with NO DB read (IDOR short-circuit preserved)", async () => {
    const rows = await getVaApprovalQueue([]);

    expect(rows).toEqual([]);
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });
});
