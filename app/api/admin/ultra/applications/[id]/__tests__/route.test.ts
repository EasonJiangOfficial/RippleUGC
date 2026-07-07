import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const findUniqueMock = vi.hoisted(() => vi.fn());
const txMock = vi.hoisted(() => ({
  ultraApplication: { update: vi.fn() },
  user: { update: vi.fn() },
}));
const transactionMock = vi.hoisted(() =>
  vi.fn(async (fn: (tx: typeof txMock) => Promise<void>) => fn(txMock)),
);
const sendEmailMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    ultraApplication: { findUnique: (...a: unknown[]) => findUniqueMock(...a) },
    $transaction: (...a: unknown[]) => transactionMock(...a),
  },
}));

vi.mock("@/lib/email/ultra-application", () => ({
  sendUltraApplicationEmail: (...a: unknown[]) => sendEmailMock(...a),
}));

import { PATCH } from "../route";

const baseApp = {
  id: "app-1",
  userId: "u-creator",
  status: "PENDING",
  notes: null,
  user: {
    id: "u-creator",
    email: "creator@test.com",
    name: "Creator",
    role: "CREATOR",
    plan: "MAX",
  },
};

function makeReq(body: unknown, id = "app-1"): NextRequest {
  return new NextRequest(`http://localhost/api/admin/ultra/applications/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  findUniqueMock.mockResolvedValue(baseApp);
  transactionMock.mockImplementation(async (fn) => fn(txMock));
});

describe("PATCH /api/admin/ultra/applications/[id]", () => {
  it("approves: sets plan ULTRA + trialDecisionMade and sends email", async () => {
    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    expect(txMock.user.update).toHaveBeenCalledWith({
      where: { id: "u-creator" },
      data: { plan: "ULTRA", trialDecisionMade: true },
    });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });

  it("rejects brand org applicants with 400", async () => {
    findUniqueMock.mockResolvedValueOnce({
      ...baseApp,
      user: { ...baseApp.user, role: "BRAND" },
    });
    const res = await PATCH(makeReq({ action: "approve" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(400);
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("waitlists without changing plan", async () => {
    const res = await PATCH(makeReq({ action: "waitlist" }), {
      params: Promise.resolve({ id: "app-1" }),
    });
    expect(res.status).toBe(200);
    expect(txMock.user.update).not.toHaveBeenCalled();
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });
});
