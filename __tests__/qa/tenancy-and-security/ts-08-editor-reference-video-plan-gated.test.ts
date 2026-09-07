/**
 * tenancy-and-security-08 — the editor-confinement exemption for the reference
 * video is INERT: the two routes it opens are now plan-gated to PRO/MAX, and an
 * editor's own account is LITE, so the editor marketplace's player answers with
 * a creator upsell.
 *
 * middleware.ts:325-339 opens exactly three GETs through the editor/VA
 * confinement — `/api/inspiration/video/[id]/insights`, `.../play` and
 * `/api/thumbnail` — and justifies it in its own words: they "are
 * `requireSession()`-gated, NOT plan-gated, so nothing paid leaks — any
 * signed-in account already reaches them … Without this the editor marketplace
 * cannot show the one thing a claim decision rests on."
 *
 * That justification stopped being true on 2026-09-03, when both routes were
 * changed from `requireSession()` to `requireInspirationUser` (owner: "limit
 * the inspiration page to pro and max plan no lite") —
 * app/api/inspiration/video/[id]/insights/route.ts:27,:42-45 and .../play/route.ts:100,:243-244.
 * `components/editor/EditorMarketplaceBoard.tsx:87,:3097` renders
 * `InlineVideoPlayer`, which fetches `.../play?probe=1`.
 *
 * Measured on lane `tenancy_and_security` (WORKER_ROLES none) as
 * qa-ts-editor-seat-a (an EDITOR seat on qa-user-brand, plan LITE,
 * isCreatorEnabled false, therefore genuinely confined — /api/campaigns 403):
 *   GET /api/inspiration/video/<id>/play?source=INSPIRATION&probe=1
 *     → 403 {"error":"This is a Pro feature. Upgrade to access it."}
 *   GET /api/inspiration/video/<id>/insights  → the same 403
 *   GET /api/thumbnail                        → reaches the handler (400 "Missing id")
 *
 * WHAT THE EDITOR IS TOLD: "This is a Pro feature. Upgrade to access it." — an
 * upsell aimed at a creator, shown to staff who cannot buy a plan, on the one
 * asset a claim decision rests on. The thumbnail still renders, so the card
 * looks playable and the play fails.
 *
 * SOURCE guard: the exempted routes must admit a confined staff seat.
 * RED at v2/qa HEAD.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROUTES = [
  "app/api/inspiration/video/[id]/insights/route.ts",
  "app/api/inspiration/video/[id]/play/route.ts",
];

function gateOf(rel: string): string {
  const src = readFileSync(path.join(process.cwd(), rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const m = src.match(/await\s+require[A-Za-z]+\(/g);
  return (m ?? []).join(",");
}

describe("tenancy-and-security-08: the editor exemption must actually open the route", () => {
  for (const rel of ROUTES) {
    it(`${rel} does not refuse a confined staff seat with a plan gate`, () => {
      // Either the route admits any session, or it admits staff explicitly.
      // `requireInspirationUser` alone 403s every editor (plan LITE).
      const gate = gateOf(rel);
      expect(gate).not.toMatch(/requireInspirationUser\(/);
    });
  }

  it("CONTROL: /api/thumbnail is still reachable by any session", () => {
    const src = readFileSync(
      path.join(process.cwd(), "app/api/thumbnail/route.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/requireInspirationUser/);
  });
});
