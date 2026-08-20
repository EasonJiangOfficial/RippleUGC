/**
 * rippleugc.com must not distribute installable software.
 *
 * THE RECURRENCE. Google Safe Browsing flagged the domain for "Deceptive
 * pages", defined by Google as pages that "attempt to trick users into doing
 * something dangerous, such as INSTALLING UNWANTED SOFTWARE or REVEALING
 * PERSONAL INFORMATION". The site did both, from one artifact:
 *
 *   public/rippleugc-cookie-bridge.zip   (served 200 application/zip, no auth)
 *
 * an MV3 Chrome extension requesting the `cookies` permission over
 * instagram.com and tiktok.com, whose background worker returned EVERY cookie
 * for those hosts — HttpOnly included — to any rippleugc.com page. The paired
 * UI (components/engagement/BatchLinkCookiesModal.tsx) wiped the user's
 * platform cookies, opened a popup on the real Instagram/TikTok login, polled
 * until a `sessionid` appeared, and uploaded it. That is session-credential
 * harvesting however it is labelled, and it was pitched to the user as "a tiny
 * extension. It just allows RippleUGC to read your login sessions."
 *
 * WHY THE EARLIER FIXES DID NOT HOLD. Two rounds of remediation shipped: the
 * callbackUrl was made relative, and X-Robots-Tag: noindex was added to
 * /api/*. Then the CTA that opened the modal was commented out. None of that
 * touched the file. The ZIP stayed reachable at a stable, unauthenticated URL
 * through every review, so each clearance was followed by another flag. The
 * artifact, not the button, was the thing being scored.
 *
 * This test fails if any installable payload returns to the public tree.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

// Archive and installer extensions. `.zip` covers the browser-extension case
// that caused the outage; the rest close the obvious workarounds.
const INSTALLABLE = [
  ".zip", ".crx", ".xpi", ".exe", ".msi", ".dmg", ".pkg", ".apk", ".deb",
  ".rpm", ".appimage", ".jar", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar",
];

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

describe("public/ ships no installable software", () => {
  it("contains no archive or installer that a visitor could download", () => {
    const root = join(process.cwd(), "public");
    expect(existsSync(root)).toBe(true);
    const offenders = walk(root).filter((f) =>
      INSTALLABLE.some((ext) => f.toLowerCase().endsWith(ext)),
    );
    expect(offenders).toEqual([]);
  });

  it("has no cookie-harvesting extension source left in the repo", () => {
    // The extension that produced the ZIP. Keeping the source invites someone
    // to rebuild and re-publish the payload.
    expect(existsSync(join(process.cwd(), "extension-cookie-bridge"))).toBe(
      false,
    );
  });

  it("has no UI that reads platform session cookies from the browser", () => {
    for (const dead of [
      "components/engagement/BatchLinkCookiesModal.tsx",
      "lib/cookie-bridge.ts",
    ]) {
      expect(existsSync(join(process.cwd(), dead))).toBe(false);
    }
  });
});
