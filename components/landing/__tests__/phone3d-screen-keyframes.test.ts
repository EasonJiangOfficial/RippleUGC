/** The scroll-scrubbed recording needs dense keyframes. The previous asset
 * had a measured 6.6-second gap. This checks the shipped MP4 directly, without
 * depending on ffprobe. It does not attribute visual artifacts to the codec.
 */

import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const MP4 = path.join(process.cwd(), "public/landing/devices/phone-screen.mp4");

/** Longest tolerated distance between keyframes, in seconds. `-g 8` at 30fps
 *  lands at 0.267; the slack absorbs a re-encode at a nearby frame rate. */
const MAX_KEYFRAME_GAP_S = 0.4;

/** Walk the box tree at `buf[start,end)` and return the payload of `type`. */
function findBox(buf: Buffer, type: string, start = 0, end = buf.length): Buffer | null {
  let off = start;
  while (off + 8 <= end) {
    const size = buf.readUInt32BE(off);
    const kind = buf.toString("ascii", off + 4, off + 8);
    if (size < 8) return null;
    const bodyStart = off + 8;
    const bodyEnd = Math.min(off + size, end);
    if (kind === type) return buf.subarray(bodyStart, bodyEnd);
    // Containers worth descending into on the way to `stbl`.
    if (["moov", "trak", "mdia", "minf", "stbl"].includes(kind)) {
      const hit = findBox(buf, type, bodyStart, bodyEnd);
      if (hit) return hit;
    }
    off += size;
  }
  return null;
}

describe("the phone's screen recording stays scrubbable", () => {
  const buf = fs.readFileSync(MP4);

  it("keeps every seek within a few frames of a keyframe", () => {
    // mdhd: timescale at byte 12 of the v0 payload (after version+flags,
    // creation, modification).
    const mdhd = findBox(buf, "mdhd");
    expect(mdhd, "no mdhd box — is this an MP4?").not.toBeNull();
    const timescale = mdhd!.readUInt32BE(12);
    expect(timescale).toBeGreaterThan(0);

    // stts: sample_count / sample_delta pairs → the time of each sample.
    const stts = findBox(buf, "stts");
    expect(stts, "no stts box").not.toBeNull();
    const sttsCount = stts!.readUInt32BE(4);
    const deltas: number[] = [];
    for (let i = 0; i < sttsCount; i++) {
      const n = stts!.readUInt32BE(8 + i * 8);
      const d = stts!.readUInt32BE(12 + i * 8);
      for (let k = 0; k < n; k++) deltas.push(d);
    }

    // stss: the sync (key) samples, 1-indexed. ABSENT means every sample is a
    // keyframe, which is the `-g 1` shape and trivially passes.
    const stss = findBox(buf, "stss");
    if (!stss) return;

    const keyCount = stss.readUInt32BE(4);
    expect(keyCount, "stss present but empty — no keyframes at all").toBeGreaterThan(1);

    // Sample index (1-based) → decode time in seconds.
    const timeOf = (sampleNo: number) => {
      let t = 0;
      for (let i = 0; i < sampleNo - 1 && i < deltas.length; i++) t += deltas[i];
      return t / timescale;
    };

    const times: number[] = [];
    for (let i = 0; i < keyCount; i++) times.push(timeOf(stss.readUInt32BE(8 + i * 4)));

    times.push(timeOf(deltas.length + 1)); // Include the final partial GOP.
    let worst = 0;
    let worstAt = 0;
    for (let i = 1; i < times.length; i++) {
      const gap = times[i] - times[i - 1];
      if (gap > worst) {
        worst = gap;
        worstAt = times[i - 1];
      }
    }

    expect(
      worst,
      `Longest keyframe gap is ${worst.toFixed(3)}s starting at ${worstAt.toFixed(3)}s ` +
        `(${keyCount} keyframes). Phone3D SCRUBS this file, so a seek into that ` +
        `span requires decoding intervening frames. Re-encode with a dense GOP:\n` +
        `  ffmpeg -i in.mov -t 11 -vf scale=720:-2 -c:v libx264 -preset slow -crf 23 \\\n` +
        `         -g 8 -keyint_min 8 -sc_threshold 0 -pix_fmt yuv420p -movflags +faststart \\\n` +
        `         -an public/landing/devices/phone-screen.mp4\n`,
    ).toBeLessThanOrEqual(MAX_KEYFRAME_GAP_S);
  });

  it("covers the whole scrubbed range the cues ask for", () => {
    // `SCREEN_CUES.end` is 10.5s; a file shorter than that leaves the last
    // beat frozen on whatever frame the seek clamped to.
    const src = fs.readFileSync(
      path.join(process.cwd(), "components/landing/Phone3D.tsx"),
      "utf8",
    );
    const end = Number(/\bend:\s*([\d.]+)/.exec(src)?.[1]);
    expect(Number.isFinite(end)).toBe(true);

    const mvhd = findBox(buf, "mvhd");
    expect(mvhd).not.toBeNull();
    const ts = mvhd!.readUInt32BE(12);
    const duration = mvhd!.readUInt32BE(16) / ts;
    expect(
      duration,
      `The recording is ${duration.toFixed(2)}s but SCREEN_CUES.end is ${end}s.`,
    ).toBeGreaterThanOrEqual(end);
  });
});
