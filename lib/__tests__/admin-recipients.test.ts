/**
 * Tests for admin-recipient resolution. Priority (task #183):
 *   1. DB setting `SiteSettings.opsAlertEmails` (admin-dashboard control) — when
 *      non-empty it is the EXCLUSIVE list (env + ADMIN users are NOT paged).
 *   2. `ADMIN_ALERT_EMAILS` env — EXCLUSIVE fallback when the DB setting is empty.
 *   3. all adminRole=ADMIN users (DB) — zero-config default.
 * Addresses are normalised + de-duplicated, with safe degradation when a DB read
 * fails and a hard guard against CONTACT_EMAIL ever bleeding in.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findMany: vi.fn() },
    siteSettings: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  adminRecipients,
  envAdminEmails,
  parseRecipientList,
  dbSettingRecipients,
} from "../admin-recipients";

const TOUCHED = ["ADMIN_ALERT_EMAILS", "CONTACT_EMAIL"];
function clearEnv() {
  for (const k of TOUCHED) delete process.env[k];
}

beforeEach(() => {
  prismaMock.user.findMany.mockReset();
  prismaMock.siteSettings.findUnique.mockReset();
  // Default: no admin-managed override → resolution falls through to env/admins.
  prismaMock.siteSettings.findUnique.mockResolvedValue({ opsAlertEmails: null });
  clearEnv();
});
afterEach(clearEnv);

// ─── Pure parsers ─────────────────────────────────────────────────────────────

describe("parseRecipientList / envAdminEmails", () => {
  it("comma-splits, trims, lowercases, dedupes", () => {
    process.env.ADMIN_ALERT_EMAILS = " A@x.com, b@x.com ,A@X.com";
    expect(envAdminEmails()).toEqual(["a@x.com", "b@x.com"]);
  });

  it("parseRecipientList handles null / empty as []", () => {
    expect(parseRecipientList(null)).toEqual([]);
    expect(parseRecipientList("")).toEqual([]);
    expect(parseRecipientList("   , ,")).toEqual([]);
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

// ─── DB setting reader ────────────────────────────────────────────────────────

describe("dbSettingRecipients", () => {
  it("reads + normalises SiteSettings.opsAlertEmails", async () => {
    prismaMock.siteSettings.findUnique.mockResolvedValueOnce({
      opsAlertEmails: " Owner@X.com , second@x.com ,owner@x.com",
    });
    expect(await dbSettingRecipients()).toEqual(["owner@x.com", "second@x.com"]);
    // Reads the singleton row, never upserts.
    expect(prismaMock.siteSettings.findUnique.mock.calls[0][0].where.id).toBe(
      "default",
    );
  });

  it("never throws — a DB failure degrades to [] (and warns)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    prismaMock.siteSettings.findUnique.mockRejectedValueOnce(
      new Error("db down"),
    );
    expect(await dbSettingRecipients()).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("SiteSettings.opsAlertEmails"),
      expect.anything(),
    );
    warn.mockRestore();
  });
});

// ─── DB setting is the authoritative admin-dashboard control ──────────────────

describe("adminRecipients — DB setting (admin dashboard control)", () => {
  it("populated DB setting is EXCLUSIVE — env AND ADMIN users are NOT paged", async () => {
    // Both an env override AND a second admin exist...
    process.env.ADMIN_ALERT_EMAILS = "envonly@x.com";
    prismaMock.user.findMany.mockResolvedValue([
      { email: "owner@x.com" },
      { email: "katie@x.com" },
    ]);
    // ...but the admin set the recipients from the dashboard — that wins.
    prismaMock.siteSettings.findUnique.mockResolvedValueOnce({
      opsAlertEmails: "chosen@x.com",
    });

    const list = await adminRecipients();
    expect(list).toEqual(["chosen@x.com"]); // NOT env, NOT the admin users
    // The DB setting short-circuits BEFORE the ADMIN-users query.
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it("normalises + dedupes the DB setting", async () => {
    prismaMock.siteSettings.findUnique.mockResolvedValueOnce({
      opsAlertEmails: "A@x.com, b@x.com ,A@X.com",
    });
    expect(await adminRecipients()).toEqual(["a@x.com", "b@x.com"]);
  });

  it("empty DB setting ('') → falls back to env override", async () => {
    prismaMock.siteSettings.findUnique.mockResolvedValueOnce({
      opsAlertEmails: "",
    });
    process.env.ADMIN_ALERT_EMAILS = "oncall@x.com";
    expect(await adminRecipients()).toEqual(["oncall@x.com"]);
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it("null DB setting + no env → falls back to ADMIN users", async () => {
    prismaMock.siteSettings.findUnique.mockResolvedValueOnce({
      opsAlertEmails: null,
    });
    prismaMock.user.findMany.mockResolvedValueOnce([{ email: "admin@x.com" }]);
    expect(await adminRecipients()).toEqual(["admin@x.com"]);
  });

  it("DB-setting read failure + env set → env list (not blank)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    prismaMock.siteSettings.findUnique.mockRejectedValueOnce(
      new Error("db down"),
    );
    process.env.ADMIN_ALERT_EMAILS = "oncall@x.com";
    expect(await adminRecipients()).toEqual(["oncall@x.com"]);
    warn.mockRestore();
  });

  it("DB-setting read failure + no env → ADMIN users (not blank)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    prismaMock.siteSettings.findUnique.mockRejectedValueOnce(
      new Error("db down"),
    );
    prismaMock.user.findMany.mockResolvedValueOnce([{ email: "admin@x.com" }]);
    expect(await adminRecipients()).toEqual(["admin@x.com"]);
    warn.mockRestore();
  });
});

// ─── Legacy env-override behaviour (unchanged) ────────────────────────────────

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
    // Exclusive override short-circuits BEFORE the DB users read.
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


  it("excludes admins with emailOnOpsAlerts=false from the zero-config fallback", async () => {
    prismaMock.user.findMany.mockResolvedValueOnce([
      { email: "active@x.com" },
    ]);
    const list = await adminRecipients();
    expect(list).toEqual(["active@x.com"]);
    expect(prismaMock.user.findMany.mock.calls[0][0].where.emailOnOpsAlerts).toBe(
      true,
    );
  });

  it("DB setting + env still authoritative — opt-out flag is not consulted", async () => {
    process.env.ADMIN_ALERT_EMAILS = "env@x.com";
    prismaMock.siteSettings.findUnique.mockResolvedValueOnce({
      opsAlertEmails: "db@x.com",
    });
    expect(await adminRecipients()).toEqual(["db@x.com"]);
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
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

  it("zero admins + no env + no DB setting → EMPTY list (skip-send) + config warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    prismaMock.user.findMany.mockResolvedValueOnce([]);
    expect(await adminRecipients()).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("no ADMIN users and no ADMIN_ALERT_EMAILS"),
    );
    warn.mockRestore();
  });

  it("CONTACT_EMAIL set but no admins/env/DB setting → still EMPTY (no bleed)", async () => {
    prismaMock.user.findMany.mockResolvedValueOnce([]);
    process.env.CONTACT_EMAIL = "contact@public.com";
    const list = await adminRecipients();
    expect(list).toEqual([]);
    expect(list).not.toContain("contact@public.com");
  });

  it("never includes CONTACT_EMAIL even alongside real admins", async () => {
    prismaMock.user.findMany.mockResolvedValueOnce([{ email: "admin@x.com" }]);
    process.env.CONTACT_EMAIL = "contact@public.com";
    // No DB setting, no ADMIN_ALERT_EMAILS → DB admins are the recipients (where
    // a real admin actually appears); CONTACT_EMAIL must NEVER bleed into it.
    const list = await adminRecipients();
    expect(list).toEqual(["admin@x.com"]);
    expect(list).not.toContain("contact@public.com");
  });
});
