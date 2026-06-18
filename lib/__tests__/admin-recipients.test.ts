/**
 * Tests for admin-recipient resolution: `ADMIN_ALERT_EMAILS` is the EXCLUSIVE
 * recipient list when set (other adminRole=ADMIN users are NOT paged), else we
 * fall back to all ADMIN users (DB). Addresses are normalised + de-duplicated,
 * with safe degradation when the DB read fails and a hard guard against
 * CONTACT_EMAIL ever bleeding in.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { adminRecipients, envAdminEmails } from "../admin-recipients";

const TOUCHED = ["ADMIN_ALERT_EMAILS", "CONTACT_EMAIL"];
function clearEnv() {
  for (const k of TOUCHED) delete process.env[k];
}

beforeEach(() => {
  prismaMock.user.findMany.mockReset();
  clearEnv();
});
afterEach(clearEnv);

describe("envAdminEmails", () => {
  it("comma-splits, trims, lowercases, dedupes", () => {
    process.env.ADMIN_ALERT_EMAILS = " A@x.com, b@x.com ,A@X.com";
    expect(envAdminEmails()).toEqual(["a@x.com", "b@x.com"]);
  });

  it("NEVER falls back to CONTACT_EMAIL (recipient-bleed guard)", () => {
    process.env.CONTACT_EMAIL = "ops@x.com";
    // ADMIN_ALERT_EMAILS is the ONLY env source — CONTACT_EMAIL is ignored.
    expect(envAdminEmails()).toEqual([]);
  });

  it("empty when ADMIN_ALERT_EMAILS is not set", () => {
    expect(envAdminEmails()).toEqual([]);
  });
});

describe("adminRecipients — exclusive env override", () => {
  it("when ADMIN_ALERT_EMAILS is set it is EXCLUSIVE — other ADMIN users are NOT paged", async () => {
    // A second admin (e.g. Katie) exists in the DB...
    prismaMock.user.findMany.mockResolvedValue([
      { email: "owner@x.com" },
      { email: "katie@x.com" },
    ]);
    // ...but the owner restricted alerts to only their address.
    process.env.ADMIN_ALERT_EMAILS = "owner@x.com, owner@x.com";

    const list = await adminRecipients();
    expect(list).toEqual(["owner@x.com"]); // katie excluded, env deduped
    // Exclusive override short-circuits BEFORE the DB read.
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it("works with zero env config (DB admins only)", async () => {
    prismaMock.user.findMany.mockResolvedValueOnce([{ email: "solo@x.com" }]);
    expect(await adminRecipients()).toEqual(["solo@x.com"]);
  });

  it("works with zero DB admins (env override only)", async () => {
    prismaMock.user.findMany.mockResolvedValueOnce([]);
    process.env.ADMIN_ALERT_EMAILS = "oncall@x.com";
    expect(await adminRecipients()).toEqual(["oncall@x.com"]);
  });

  it("queries on adminRole ADMIN", async () => {
    prismaMock.user.findMany.mockResolvedValueOnce([{ email: "a@x.com" }]);
    await adminRecipients();
    expect(prismaMock.user.findMany.mock.calls[0][0].where.adminRole).toBe(
      "ADMIN",
    );
  });
});

describe("adminRecipients — degradation", () => {
  it("DB failure + env override → env list (not blank)", async () => {
    prismaMock.user.findMany.mockRejectedValueOnce(new Error("db down"));
    process.env.ADMIN_ALERT_EMAILS = "oncall@x.com";
    expect(await adminRecipients()).toEqual(["oncall@x.com"]);
  });

  it("DB failure + no env → EMPTY list (skip-send, never a default address)", async () => {
    prismaMock.user.findMany.mockRejectedValueOnce(new Error("db down"));
    expect(await adminRecipients()).toEqual([]);
  });

  it("zero admins + no env → EMPTY list (skip-send) + config warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    prismaMock.user.findMany.mockResolvedValueOnce([]);
    expect(await adminRecipients()).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("no ADMIN users and no ADMIN_ALERT_EMAILS"),
    );
    warn.mockRestore();
  });

  it("CONTACT_EMAIL set but no admins/env → still EMPTY (no bleed)", async () => {
    prismaMock.user.findMany.mockResolvedValueOnce([]);
    process.env.CONTACT_EMAIL = "contact@public.com";
    const list = await adminRecipients();
    expect(list).toEqual([]);
    expect(list).not.toContain("contact@public.com");
  });

  it("never includes CONTACT_EMAIL even alongside real admins", async () => {
    prismaMock.user.findMany.mockResolvedValueOnce([{ email: "admin@x.com" }]);
    process.env.CONTACT_EMAIL = "contact@public.com";
    // No ADMIN_ALERT_EMAILS → DB admins are the recipients (where a real admin
    // actually appears); CONTACT_EMAIL must NEVER bleed into the list.
    const list = await adminRecipients();
    expect(list).toEqual(["admin@x.com"]);
    expect(list).not.toContain("contact@public.com");
  });
});
