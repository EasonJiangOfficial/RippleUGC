/**
 * Pure validators for roadmap step INPUT FIELDS: per-type value shape
 * validation, type↔mapping compatibility, and the required-field completion
 * gate (gateFieldResponses — the piece recordRoadmapCompletion delegates to).
 * No prisma/mocking needed — everything here is deterministic and pure.
 */
import { describe, it, expect } from "vitest";
import {
  validateFieldValue,
  mappingCompatibleWithType,
  gateFieldResponses,
  ROADMAP_STEP_FIELD_MAX,
  type StepFieldForGate,
} from "@/lib/community/roadmap-step-fields";

describe("validateFieldValue", () => {
  describe("TEXT", () => {
    it("accepts a normal non-empty string", () => {
      expect(validateFieldValue("TEXT", "Hello world")).toEqual({ ok: true, value: "Hello world" });
    });
    it("rejects a whitespace-only value (no real answer)", () => {
      const r = validateFieldValue("TEXT", "   ");
      expect(r.ok).toBe(false);
    });
    it("rejects a value over the 2000-char cap", () => {
      const r = validateFieldValue("TEXT", "a".repeat(2001));
      expect(r.ok).toBe(false);
    });
    it("accepts exactly the 2000-char boundary", () => {
      const r = validateFieldValue("TEXT", "a".repeat(2000));
      expect(r.ok).toBe(true);
    });
  });

  describe("NUMBER", () => {
    it("accepts a plain integer", () => {
      expect(validateFieldValue("NUMBER", "42")).toEqual({ ok: true, value: "42" });
    });
    it("accepts a decimal", () => {
      const r = validateFieldValue("NUMBER", "3.14");
      expect(r).toEqual({ ok: true, value: "3.14" });
    });
    it("rejects non-numeric text", () => {
      expect(validateFieldValue("NUMBER", "not a number").ok).toBe(false);
    });
    it("REJECTS 1e999 (JSON→Infinity hazard, lib/pay-validation.ts precedent)", () => {
      const r = validateFieldValue("NUMBER", "1e999");
      expect(r.ok).toBe(false);
    });
    it("rejects a magnitude beyond the explicit cap even though finite", () => {
      const r = validateFieldValue("NUMBER", "1e15");
      expect(r.ok).toBe(false);
    });
    it("accepts a negative number within range", () => {
      expect(validateFieldValue("NUMBER", "-500").ok).toBe(true);
    });
  });

  describe("URL (hardened httpUrlSchema)", () => {
    it("accepts a plain https URL", () => {
      expect(validateFieldValue("URL", "https://example.com/portfolio")).toEqual({
        ok: true,
        value: "https://example.com/portfolio",
      });
    });
    it("REJECTS javascript: (XSS-via-link hazard)", () => {
      expect(validateFieldValue("URL", "javascript:alert(document.cookie)").ok).toBe(false);
    });
    it("REJECTS data: URLs", () => {
      expect(validateFieldValue("URL", "data:text/html,<script>alert(1)</script>").ok).toBe(false);
    });
    it("REJECTS file: URLs", () => {
      expect(validateFieldValue("URL", "file:///etc/passwd").ok).toBe(false);
    });
    it("rejects a non-URL string", () => {
      expect(validateFieldValue("URL", "not a url").ok).toBe(false);
    });
  });

  describe("PHONE (permissive, no repo precedent)", () => {
    it("accepts a plausible international format", () => {
      expect(validateFieldValue("PHONE", "+1 (555) 123-4567").ok).toBe(true);
    });
    it("rejects a too-short value", () => {
      expect(validateFieldValue("PHONE", "12345").ok).toBe(false);
    });
    it("rejects letters", () => {
      expect(validateFieldValue("PHONE", "call-me-maybe").ok).toBe(false);
    });
  });

  describe("EMAIL", () => {
    it("accepts a normal email", () => {
      expect(validateFieldValue("EMAIL", "creator@example.com")).toEqual({
        ok: true,
        value: "creator@example.com",
      });
    });
    it("rejects a malformed email", () => {
      expect(validateFieldValue("EMAIL", "not-an-email").ok).toBe(false);
    });
    it("accepts exactly the 254-char boundary", () => {
      // local part padded so the FULL address is exactly 254 chars.
      const domain = "@example.com"; // 12 chars
      const local = "a".repeat(254 - domain.length); // 242 chars
      const email = local + domain;
      expect(email).toHaveLength(254);
      expect(validateFieldValue("EMAIL", email).ok).toBe(true);
    });
    it("rejects 255 chars (one over the boundary)", () => {
      const domain = "@example.com";
      const local = "a".repeat(255 - domain.length);
      const email = local + domain;
      expect(email).toHaveLength(255);
      expect(validateFieldValue("EMAIL", email).ok).toBe(false);
    });
  });
});

describe("mappingCompatibleWithType", () => {
  it("NONE is always compatible", () => {
    expect(mappingCompatibleWithType("TEXT", "NONE")).toBe(true);
    expect(mappingCompatibleWithType("EMAIL", "NONE")).toBe(true);
    expect(mappingCompatibleWithType("URL", "NONE")).toBe(true);
  });
  it("PORTFOLIO_URL requires type URL", () => {
    expect(mappingCompatibleWithType("URL", "PORTFOLIO_URL")).toBe(true);
    expect(mappingCompatibleWithType("TEXT", "PORTFOLIO_URL")).toBe(false);
    expect(mappingCompatibleWithType("EMAIL", "PORTFOLIO_URL")).toBe(false);
  });
  it("PHONE mapping requires type PHONE", () => {
    expect(mappingCompatibleWithType("PHONE", "PHONE")).toBe(true);
    expect(mappingCompatibleWithType("TEXT", "PHONE")).toBe(false);
    expect(mappingCompatibleWithType("URL", "PHONE")).toBe(false);
  });
  it("EMAIL type can NEVER be assigned a live mapping (structural — only NONE exists for it)", () => {
    expect(mappingCompatibleWithType("EMAIL", "PORTFOLIO_URL")).toBe(false);
    expect(mappingCompatibleWithType("EMAIL", "PHONE")).toBe(false);
  });
});

describe("gateFieldResponses (required-field completion gate)", () => {
  const urlField: StepFieldForGate = { id: "f1", type: "URL", required: true };
  const optionalText: StepFieldForGate = { id: "f2", type: "TEXT", required: false };

  it("passes when all required fields have valid values", () => {
    const r = gateFieldResponses([urlField], [{ fieldId: "f1", value: "https://x.com/p" }]);
    expect(r).toEqual({ ok: true, validated: [{ fieldId: "f1", value: "https://x.com/p" }] });
  });

  it("rejects when a required field is missing entirely", () => {
    const r = gateFieldResponses([urlField], []);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.fieldErrors).toEqual({ f1: "This field is required" });
  });

  it("rejects when a required field's value is an empty string", () => {
    const r = gateFieldResponses([urlField], [{ fieldId: "f1", value: "   " }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.fieldErrors.f1).toBe("This field is required");
  });

  it("rejects when a required field's value fails type validation (per-field error, not generic)", () => {
    const r = gateFieldResponses([urlField], [{ fieldId: "f1", value: "javascript:alert(1)" }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.fieldErrors.f1).toBeTruthy();
  });

  it("an OPTIONAL field left blank is simply skipped (not an error, not in validated)", () => {
    const r = gateFieldResponses([urlField, optionalText], [{ fieldId: "f1", value: "https://x.com" }]);
    expect(r).toEqual({ ok: true, validated: [{ fieldId: "f1", value: "https://x.com" }] });
  });

  it("an OPTIONAL field with an INVALID value is still rejected (format-validated even when optional)", () => {
    const r = gateFieldResponses([urlField, optionalText], [
      { fieldId: "f1", value: "https://x.com" },
      { fieldId: "f2", value: "a".repeat(2001) },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.fieldErrors.f2).toBeTruthy();
  });

  it("CROSS-TENANT / CROSS-STEP: a fieldId not belonging to this step's fields is rejected outright", () => {
    const r = gateFieldResponses([urlField], [
      { fieldId: "f1", value: "https://x.com" },
      { fieldId: "someone-elses-field", value: "hax" },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.fieldErrors["someone-elses-field"]).toBe("Field does not belong to this step");
  });

  it("a double response for the same fieldId in the submitted array: the LAST value wins", () => {
    const r = gateFieldResponses([urlField], [
      { fieldId: "f1", value: "https://old.com" },
      { fieldId: "f1", value: "https://new.com" },
    ]);
    expect(r).toEqual({ ok: true, validated: [{ fieldId: "f1", value: "https://new.com" }] });
  });

  it("respects the ROADMAP_STEP_FIELD_MAX constant (sanity — used by the array schemas)", () => {
    expect(ROADMAP_STEP_FIELD_MAX).toBe(10);
  });
});
