/**
 * lib/editor/__tests__/tax-form-catalog.test.ts
 *
 * WHICH FORM, AND WHERE THE BLANK ONE COMES FROM.
 *
 * Owner, 2026-08-09, verbatim: "can I just send them a form through ripple and
 * they have to fill it out and reupload it into ripple and we're good". His
 * editors are in the PHILIPPINES.
 *
 * ═══ THE TWO PROPERTIES THAT WOULD BE WORST TO GET WRONG ═══════════════════
 *   1. THE BLANK FORM IS THE IRS'S, over HTTPS, on irs.gov. A fabricated tax
 *      form — even a faithful-looking one — would mean an editor signs a
 *      document that is not the IRS's and the payer's file contains something
 *      that is not a W-8BEN. This file pins the host and the scheme.
 *   2. THE STORAGE KEY CARRIES NOTHING KNOWABLE. The media bucket still
 *      answers anonymous GETs (lib/storage-url.ts), so the key is the only
 *      thing between the internet and a document with a legal name, a home
 *      address, a date of birth and a foreign TIN on it.
 */
import { describe, it, expect } from "vitest";
import {
  EDITOR_TAX_FORM_CONTENT_TYPES,
  EDITOR_TAX_FORM_PREFIX,
  EDITOR_TAX_FORM_TYPES,
  IRS_FORM_HOST,
  MAX_TAX_FORM_BYTES,
  TAX_FORM_DOWNLOAD_EXPIRY_SECONDS,
  allowedTaxFormTypes,
  editorTaxFormStoragePath,
  isAllowedTaxFormContentType,
  isEditorTaxFormType,
  isOwnedEditorTaxFormPath,
  normaliseTaxFormContentType,
  requiredTaxFormType,
  taxFormExtension,
  taxFormLinks,
} from "../tax-form-catalog";

describe("which certificate the ONE question implies", () => {
  it("a NON-US editor files a W-8BEN, with W-8BEN-E available beside it", () => {
    // The owner's editors are individuals in the Philippines, so the INDIVIDUAL
    // form is the default. W-8BEN-E is offered rather than asked about, because
    // a second question up front taxes everybody with a distinction that
    // applies to almost none of them — and offering only W-8BEN would quietly
    // mis-document anyone who invoices through a company.
    expect(allowedTaxFormTypes(false)).toEqual(["W8BEN", "W8BENE"]);
    expect(requiredTaxFormType(false)).toBe("W8BEN");
  });

  it("a US person files a W-9, and only a W-9", () => {
    expect(allowedTaxFormTypes(true)).toEqual(["W9"]);
    expect(requiredTaxFormType(true)).toBe("W9");
  });

  it("the two branches share no form — a W-9 is never right for a foreign editor", () => {
    const foreign = new Set(allowedTaxFormTypes(false));
    for (const t of allowedTaxFormTypes(true)) {
      expect(foreign.has(t)).toBe(false);
    }
  });

  it("every declared type is reachable from one of the two answers", () => {
    // Non-vacuity: a type nobody can ever be offered is dead weight that will
    // rot, and a DB CHECK that allows it is a hole.
    const reachable = new Set([
      ...allowedTaxFormTypes(true),
      ...allowedTaxFormTypes(false),
    ]);
    expect([...reachable].sort()).toEqual([...EDITOR_TAX_FORM_TYPES].sort());
  });

  it("rejects anything that is not one of the three", () => {
    for (const bad of ["W8", "1099", "", null, undefined, 9, "w8ben"]) {
      expect(isEditorTaxFormType(bad)).toBe(false);
    }
    for (const good of EDITOR_TAX_FORM_TYPES) {
      expect(isEditorTaxFormType(good)).toBe(true);
    }
  });
});

describe("⛔ the blank form is the IRS's, and Ripple hosts none", () => {
  it.each([...EDITOR_TAX_FORM_TYPES])(
    "%s links an https irs.gov PDF and its instructions",
    (formType) => {
      const links = taxFormLinks(formType);
      for (const url of [
        links.blankFormUrl,
        links.instructionsUrl,
        links.aboutUrl,
      ]) {
        const parsed = new URL(url);
        expect(parsed.protocol).toBe("https:");
        // ⚠️ EXACT HOST. A lookalike domain serving a "helpfully pre-filled"
        // W-8BEN is the phishing shape this pins shut.
        expect(parsed.hostname).toBe(IRS_FORM_HOST);
      }
      expect(links.blankFormUrl).toMatch(/\.pdf$/);
      expect(links.instructionsUrl).toMatch(/\.pdf$/);
      expect(links.label).toMatch(/^W-8BEN$|^W-8BEN-E$|^W-9$/);
      expect(links.who.length).toBeGreaterThan(0);
    },
  );

  it("the form and its instructions are DIFFERENT documents", () => {
    for (const t of EDITOR_TAX_FORM_TYPES) {
      const l = taxFormLinks(t);
      expect(l.blankFormUrl).not.toBe(l.instructionsUrl);
    }
  });

  it("no link points at Ripple — we do not serve a tax form we made", () => {
    for (const t of EDITOR_TAX_FORM_TYPES) {
      const l = taxFormLinks(t);
      for (const url of [l.blankFormUrl, l.instructionsUrl, l.aboutUrl]) {
        expect(url).not.toMatch(/rippleugc|localhost|\/api\//);
      }
    }
  });

  it("the three forms are three distinct PDFs", () => {
    const urls = EDITOR_TAX_FORM_TYPES.map((t) => taxFormLinks(t).blankFormUrl);
    expect(new Set(urls).size).toBe(urls.length);
  });
});

describe("what may be uploaded as a signed copy", () => {
  it("accepts a PDF and a phone photo", () => {
    // Someone without a scanner prints, signs and photographs it. Refusing
    // that leaves a payment blocked over file format.
    for (const ok of ["application/pdf", "image/jpeg", "image/png", "image/heic"]) {
      expect(isAllowedTaxFormContentType(ok)).toBe(true);
    }
  });

  it("⛔ refuses an SVG, an archive and anything executable", () => {
    // An SVG is a script host, and this object is opened in an ADMIN's browser
    // through a signed URL.
    for (const bad of [
      "image/svg+xml",
      "text/html",
      "application/zip",
      "application/x-msdownload",
      "text/plain",
      "video/mp4",
      "",
    ]) {
      expect(isAllowedTaxFormContentType(bad), bad).toBe(false);
    }
  });

  it("normalises parameters and case before deciding", () => {
    expect(normaliseTaxFormContentType("APPLICATION/PDF; charset=utf-8")).toBe(
      "application/pdf",
    );
    expect(isAllowedTaxFormContentType("Application/Pdf ; x=1")).toBe(true);
  });

  it("caps the upload at 25 MB", () => {
    expect(MAX_TAX_FORM_BYTES).toBe(25 * 1024 * 1024);
  });

  it("the allowlist is non-empty (the guard is not vacuous)", () => {
    expect(EDITOR_TAX_FORM_CONTENT_TYPES.size).toBeGreaterThan(0);
  });
});

describe("⚠️ THE STORAGE KEY IS THE SECRET", () => {
  const TOKEN = "abcdefghijklmnopqrstuvwxabcdefghijklmnopqrstuvwx";

  it("is built from the token and a FIXED filename — never the editor's own", () => {
    // `juan-dela-cruz-w8ben-signed.pdf` would name the person inside the
    // secret. The final segment is always `form.<ext>`.
    const key = editorTaxFormStoragePath(TOKEN, "application/pdf");
    expect(key).toBe(`${EDITOR_TAX_FORM_PREFIX}/${TOKEN}/form.pdf`);
    expect(key.split("/").pop()).toBe("form.pdf");
  });

  it("the extension follows the CONTENT TYPE, not a filename", () => {
    expect(taxFormExtension("image/jpeg")).toBe("jpg");
    expect(taxFormExtension("image/png")).toBe("png");
    expect(taxFormExtension("application/pdf")).toBe("pdf");
    // An unknown type never yields a dangerous extension.
    expect(taxFormExtension("text/html")).toBe("bin");
  });

  it("lives under its own prefix, apart from every other upload namespace", () => {
    expect(EDITOR_TAX_FORM_PREFIX).toBe("editor-tax-forms");
    // Not shared with edit deliveries or ingredients — a separate prefix is
    // what makes a future bucket policy able to treat it differently.
    expect(EDITOR_TAX_FORM_PREFIX).not.toBe("edit-deliveries");
    expect(EDITOR_TAX_FORM_PREFIX).not.toBe("edit-requests");
  });

  it("accepts a key in the namespace and refuses traversal, absolutes and NULs", () => {
    expect(isOwnedEditorTaxFormPath(`${EDITOR_TAX_FORM_PREFIX}/x/form.pdf`)).toBe(
      true,
    );
    for (const bad of [
      "",
      "/editor-tax-forms/x/form.pdf",
      "editor-tax-forms/../edit-deliveries/x.mp4",
      "editor-tax-forms\\x\\form.pdf",
      "editor-tax-forms/x/\u0000form.pdf",
      "edit-deliveries/x/form.pdf",
      "editor-tax-forms/",
      "editor-tax-forms",
    ]) {
      expect(isOwnedEditorTaxFormPath(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("the signed download is SHORT-LIVED", () => {
    // Long enough to click, too short to be useful sitting in a chat log.
    expect(TAX_FORM_DOWNLOAD_EXPIRY_SECONDS).toBeLessThanOrEqual(300);
    expect(TAX_FORM_DOWNLOAD_EXPIRY_SECONDS).toBeGreaterThan(0);
  });
});
