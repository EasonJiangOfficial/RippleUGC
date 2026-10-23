import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  EMAIL_BRAND,
  emailEyebrow,
  emailShell,
  emailUnsubscribeBlock,
  emailSettingsEmailsUrl,
} from "../brand";

describe("shared email logo", () => {
  it("renders one absolute PNG logo with dimensions and an accessible fallback", () => {
    const html = emailShell(`${emailEyebrow()}<h1>Post scheduled</h1>`);
    expect(html.match(/<img\b/g)).toHaveLength(1);
    expect(html).toContain('src="https://www.rippleugc.com/Full-black-transparent.png"');
    expect(html).toContain('alt="Ripple"');
    expect(html).toContain('width="159" height="40"');
    expect(html).not.toContain(">RippleUGC</p>");
  });

  it("does not repeat the brand eyebrow for status emails", () => {
    expect(emailEyebrow("RippleUGC", EMAIL_BRAND.danger)).toBe("");
    expect(emailEyebrow("RippleUGC", EMAIL_BRAND.success)).toBe("");
  });

  it("preserves custom labels, content, footer links and shell width", () => {
    const inner = `${emailEyebrow("Editor payouts")}<p>Payment ready</p><a href="https://www.rippleugc.com/settings">Unsubscribe</a>`;
    expect(emailEyebrow("Editor payouts")).toContain(">Editor payouts</p>");
    expect(emailShell(inner, 640)).toContain(inner);
    expect(emailShell(inner, 640)).toContain("max-width:640px");
  });

  it("puts an Unsubscribe button on every shell that opens Settings emails", () => {
    const html = emailShell("<p>Post is live</p>");
    expect(html).toContain(">Unsubscribe</a>");
    expect(html).toContain("/settings#emails");
    expect(html).toContain(emailSettingsEmailsUrl());
    expect(emailUnsubscribeBlock()).toContain(">Unsubscribe</a>");
  });

  it("every Ripple HTML email sender uses the shared Unsubscribe block", () => {
    const root = join(__dirname, "../../..");
    const skip = new Set([
      "lib/email/outbox.ts",
      "lib/email/direct-send.ts",
      "lib/email/providers.ts",
      "lib/email/video-card.ts",
    ]);
    const missing: string[] = [];
    for (const dir of ["lib", "app"]) {
      for (const file of walkTs(join(root, dir))) {
        const rel = file.slice(root.length + 1);
        if (skip.has(rel)) continue;
        const src = readFileSync(file, "utf8");
        const flat = src.replace(/\s+/g, " ");
        const sends =
          flat.includes("enqueueEmail(") ||
          flat.includes("sendEmailNow(") ||
          flat.includes(".emails.send(") ||
          flat.includes("emails .send(");
        const hasHtml =
          src.includes("<div") ||
          src.includes("<p") ||
          src.includes("<h1") ||
          src.includes("<h2") ||
          src.includes("<table");
        if (!sends || !hasHtml) continue;
        if (src.includes("emailShell(") || src.includes("emailUnsubscribeBlock(")) {
          continue;
        }
        missing.push(rel);
      }
    }
    expect(missing).toEqual([]);
  });
});

function walkTs(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "__tests__" || name === ".next") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walkTs(p, acc);
    else if (name.endsWith(".ts") || name.endsWith(".tsx")) acc.push(p);
  }
  return acc;
}
