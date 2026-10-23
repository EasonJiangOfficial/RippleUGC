/**
 * EVERY GOOGLE CONNECT MUST OFFER AN ACCOUNT CHOOSER.
 *
 * ═══ THE BUG THIS EXISTS TO PREVENT ═════════════════════════════════════════
 *
 * Reported from production on 2026-08-26: a creator could only ever connect the
 * Google account their BROWSER was already signed into. Every attempt to
 * connect a second account silently re-attached the first.
 *
 * That is not a Google quirk, it is what `prompt=consent` means. Google reads
 * the browser session, finds exactly one signed-in account, and — because
 * `consent` asks only for scope approval, never for identity — skips the
 * chooser entirely and returns a token for that account.
 *
 * It matters here more than in most products because a creator connects a
 * DIFFERENT social account per UGC deal. "Whichever account this browser
 * happens to hold" is never the right answer, and the failure is silent: the
 * connect appears to succeed, just against the wrong identity.
 *
 * `select_account` restores the chooser. The values are space-delimited and
 * compose, so keeping `consent` alongside preserves the refresh-token
 * guarantee that `access_type=offline` + `prompt=consent` provides — dropping
 * `consent` to "fix" this would trade one silent breakage for another, because
 * Google omits `refresh_token` on a re-consent it considers unnecessary.
 *
 * ═══ WHY A SOURCE-READING TEST ══════════════════════════════════════════════
 *
 * The authorize URL is built and handed to `NextResponse.redirect` inside a
 * route handler that first does auth, plan gating and DB work. Reaching the
 * URL-building line through that path costs a pile of mocks that would need
 * re-mocking on every unrelated change to those gates — and a mock drifting
 * out of date is exactly how a guard stops guarding. Reading the source keeps
 * the assertion pinned to the one thing that must stay true.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Routes that build a Google authorize URL themselves. */
const GOOGLE_CONNECT_ROUTES = [
  "app/api/oauth/youtube/route.ts",
  "app/api/oauth/google-drive/route.ts",
] as const;

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("Google connect routes offer an account chooser", () => {
  it.each(GOOGLE_CONNECT_ROUTES)("%s asks for select_account", (rel) => {
    const src = read(rel);
    const prompt = src.match(/prompt:\s*"([^"]+)"/);

    expect(
      prompt,
      `${rel} builds a Google authorize URL but sets no \`prompt\`. Without ` +
        `prompt=select_account Google reuses the browser's signed-in account ` +
        `and the creator can never connect a second one.`,
    ).not.toBeNull();

    expect(
      prompt![1]!.split(/\s+/),
      `${rel} sets prompt="${prompt![1]}". It must include \`select_account\` ` +
        `— see this file's header for why "consent" alone silently connects ` +
        `the wrong account.`,
    ).toContain("select_account");
  });

  it.each(GOOGLE_CONNECT_ROUTES)("%s still guarantees a refresh token", (rel) => {
    const src = read(rel);
    const prompt = src.match(/prompt:\s*"([^"]+)"/)![1]!;

    // access_type=offline alone is not enough: Google returns refresh_token only
    // on a consent it considers fresh, so the pair must survive together.
    expect(
      src,
      `${rel} dropped access_type=offline; the connect would stop returning a ` +
        `refresh_token and every posting job would fail once the access token ` +
        `expires.`,
    ).toMatch(/access_type:\s*"offline"/);

    expect(
      prompt.split(/\s+/),
      `${rel} dropped \`consent\` from prompt. Keep BOTH values — ` +
        `select_account fixes identity, consent keeps the refresh token.`,
    ).toContain("consent");
  });
});
