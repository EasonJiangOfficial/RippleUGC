/**
 * editing-delivery-and-money-out-02 (MINOR) — the Video row minted when an
 * editor delivers a cut hardcodes `mimeType: "video/mp4"` and `sizeBytes: 0`,
 * regardless of what was actually delivered. A .mov or .webm cut becomes a
 * "video/mp4" row of size 0, and GET /api/videos/[id]/stream sets its
 * Content-Type straight from `Video.mimeType`, so it serves a non-mp4 file
 * labelled mp4 — the same wrong-container class as the HEVC black-player
 * incident (memory: HEVC, not MIME, breaks video playback).
 *
 * Black-box repro on lane editing_delivery (QA_PORT=3102): claim qa-ed-c1-2,
 * presign+PUT a `video/webm` cut, POST /api/editor/requests/qa-ed-c1-2/deliver.
 * The delivered request carries scheduledPostId qa-ed-post-c1, so
 * attachDeliveredCutInTx mints a Video: observed
 *   {mimeType:"video/mp4", sizeBytes:"0", filename:"attached.webm"}.
 *
 * White-box witness: the delivery mint must carry the real delivered MIME type
 * and size (headObject already reads both at the route boundary — deliver
 * route reads head.contentType and head.contentLength — they are simply thrown
 * away before the mint). RED until the mint stops hardcoding.
 *
 * Suspected cause: lib/editor/requests.ts:1424-1438 attachDeliveredCutInTx
 * (sizeBytes: BigInt(0), mimeType: "video/mp4"); the discarded truth is
 * app/api/editor/requests/[id]/deliver/route.ts head.contentType/contentLength.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const src = readFileSync(path.join(ROOT, "lib/editor/requests.ts"), "utf8");

// Isolate attachDeliveredCutInTx so a legitimate placeholder elsewhere does not
// mask the defect.
const fn = (() => {
  const start = src.indexOf("async function attachDeliveredCutInTx");
  const end = src.indexOf("\nexport async function deliverEditRequest");
  return src.slice(start, end);
})();

describe("editing-delivery-and-money-out-02: delivered Video placeholder mime/size", () => {
  it("attachDeliveredCutInTx was located", () => {
    expect(fn.length).toBeGreaterThan(0);
  });

  it("must not hardcode mimeType video/mp4 for the delivered cut (RED today)", () => {
    expect(fn).not.toContain('mimeType: "video/mp4"');
  });

  it("must not mint the delivered cut with sizeBytes 0 (RED today)", () => {
    expect(fn).not.toContain("sizeBytes: BigInt(0)");
  });
});
