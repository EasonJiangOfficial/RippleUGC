/**
 * Pure-helper tests for the admin Create Brand / Create Community card logic.
 *
 * These run in the fast `node` env (no DOM). They pin the decision logic that
 * the two cards share — noun/copy resolution, the empty-form factory (and the
 * org type it bakes in), and the client-side validation that mirrors the
 * server's required-field + password rules.
 */
import { describe, it, expect } from "vitest";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import {
  accountNoun,
  accountDescription,
  isCommunityOrgType,
  emptyCreateOrgForm,
  validateCreateOrgForm,
  type CreateOrgForm,
} from "@/app/admin/components/createOrgForm";

const baseValid: CreateOrgForm = {
  email: "brand@example.com",
  password: "password123",
  brandName: "Acme Corp",
  brandWebsite: "",
  brandLogo: "",
  primaryColor: "#3B82F6",
  secondaryColor: "#06B6D4",
  orgType: "BRAND",
};

describe("isCommunityOrgType / accountNoun / accountDescription", () => {
  it("classifies BRAND as a brand", () => {
    expect(isCommunityOrgType("BRAND")).toBe(false);
    expect(accountNoun("BRAND")).toBe("Brand");
    expect(accountDescription("BRAND")).toMatch(/campaigns, posting/i);
  });

  it("classifies COMMUNITY as a community", () => {
    expect(isCommunityOrgType(COMMUNITY_ORG_TYPE)).toBe(true);
    expect(accountNoun(COMMUNITY_ORG_TYPE)).toBe("Community");
    expect(accountDescription(COMMUNITY_ORG_TYPE)).toMatch(/metrics-only/i);
  });
});

describe("emptyCreateOrgForm", () => {
  it("bakes in the BRAND org type and clears all text fields", () => {
    const form = emptyCreateOrgForm("BRAND");
    expect(form.orgType).toBe("BRAND");
    expect(form.email).toBe("");
    expect(form.password).toBe("");
    expect(form.brandName).toBe("");
    expect(form.brandWebsite).toBe("");
    expect(form.brandLogo).toBe("");
    // Default brand colors are pre-populated.
    expect(form.primaryColor).toBe("#3B82F6");
    expect(form.secondaryColor).toBe("#06B6D4");
  });

  it("bakes in the COMMUNITY org type", () => {
    expect(emptyCreateOrgForm(COMMUNITY_ORG_TYPE).orgType).toBe(COMMUNITY_ORG_TYPE);
  });

  it("returns a fresh object each call (no shared mutable reference)", () => {
    const a = emptyCreateOrgForm("BRAND");
    const b = emptyCreateOrgForm("BRAND");
    expect(a).not.toBe(b);
  });
});

describe("validateCreateOrgForm", () => {
  it("returns null for a fully valid brand form", () => {
    expect(validateCreateOrgForm(baseValid)).toBeNull();
  });

  it("returns null for a fully valid community form", () => {
    expect(validateCreateOrgForm({ ...baseValid, orgType: COMMUNITY_ORG_TYPE })).toBeNull();
  });

  it("flags a blank brand name (and words the error 'brand name')", () => {
    const err = validateCreateOrgForm({ ...baseValid, brandName: "" });
    expect(err).toMatch(/brand name are required/i);
  });

  it("flags a whitespace-only brand name", () => {
    expect(validateCreateOrgForm({ ...baseValid, brandName: "   " })).not.toBeNull();
  });

  it("words the blank-name error 'community name' for a community form", () => {
    const err = validateCreateOrgForm({ ...baseValid, orgType: COMMUNITY_ORG_TYPE, brandName: "" });
    expect(err).toMatch(/community name are required/i);
  });

  it("flags a blank email", () => {
    expect(validateCreateOrgForm({ ...baseValid, email: "" })).not.toBeNull();
    expect(validateCreateOrgForm({ ...baseValid, email: "   " })).not.toBeNull();
  });

  it("flags a missing password", () => {
    expect(validateCreateOrgForm({ ...baseValid, password: "" })).not.toBeNull();
  });

  it("flags a password shorter than 8 characters (and does NOT trim it)", () => {
    expect(validateCreateOrgForm({ ...baseValid, password: "short" })).toMatch(/at least 8/i);
    // Whitespace counts toward length — server hashes it verbatim.
    expect(validateCreateOrgForm({ ...baseValid, password: "        " })).toBeNull();
  });

  it("accepts an exactly-8-character password (boundary)", () => {
    expect(validateCreateOrgForm({ ...baseValid, password: "12345678" })).toBeNull();
  });
});
