/**
 * BUILD THE THREE INTERLUDE IMAGES: the pictures the owner picked for the
 * three feature paragraphs on the phone's screen.
 *
 * Owner, 2026-09-04: *"add images to th phone feature explanaiton screens,
 * this is for inspo, this is for auto editing, this is for auto warmup and
 * posting"*. He sent them as GIFs, which is the one format that must not ship:
 * `ideation.gif` alone is 1.07 MB for 40 frames of 480x296, and a GIF cannot
 * be drawn into a canvas frame by frame anyway (an `<img>` animates on its own
 * clock, invisible to `drawImage`). So each animated one becomes a real video
 * the composite can hold a frame of, and the still one becomes a WebP.
 *
 * The sources live in assets/landing/interludes (not public/), so this is reproducible from
 * the checkout alone:
 *
 *   npx tsx scripts/build-landing-interludes.mts
 *
 * Output, under `public/landing/interludes/`:
 *
 *   <name>.webm   VP9                  animated only
 *   <name>.mp4    H.264, yuv420p, +faststart
 *   <name>.webp   the first frame      all three (the still IS this file)
 *
 * ⚠️ NATIVE SIZE, NO UPSCALE. The box on the glass is 600x375 texture px shown
 * at roughly 0.45x, so ~270 CSS px wide: every source already has more pixels
 * than the box can use, and enlarging one buys bytes and no detail.
 *
 * ⚠️ `posting` GETS ITS OWN CRF, AND IT IS NOT A TASTE CALL. That GIF is close
 * to a cinemagraph: its whole animation is a faint glimmer, 6.5% of its pixels
 * at a low amplitude. Measured 2026-09-04, VP9 at CRF 32 read that as noise and
 * flattened it to 0.9%, and on the glass, where the 720x1566 texture is shown
 * at roughly 0.45x, a screenshot pair 1.5s apart came back BYTE IDENTICAL
 * while the element itself was playing. CRF 24 keeps the glimmer, for 22 KB.
 * `ideation` moves plainly and stays at 32, where it costs a third as much.
 *
 * ⚠️ `editing.gif` IS A STILL. ffprobe reports one frame and a full decode
 * confirms it, so it gets the WebP and nothing else. A one-frame video would
 * be a decoder, a network request and a play() call to show a picture.
 */

import { execFile } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import sharp from "sharp";

const run = promisify(execFile);

const DIR = path.join(process.cwd(), "public/landing/interludes");
// The source GIFs live OUTSIDE public/ (assets/landing/interludes) so the
// 1.2 MB originals are never served or deployed; only the outputs ship.
const SRC_DIR = path.join(process.cwd(), "assets", "landing", "interludes");

/** The three, in the order `WORD_STACK_INTERLUDES` runs them, with their CRFs. */
const SOURCES = [
  { name: "ideation", webm: 32, mp4: 24 },
  { name: "editing", webm: 32, mp4: 24 },
  { name: "posting", webm: 24, mp4: 20 },
] as const;

const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`;

/** How many frames the GIF really holds: the still is decided by this, not by a name. */
async function frames(src: string): Promise<number> {
  const { stdout } = await run("ffprobe", [
    "-v", "error",
    "-count_frames",
    "-select_streams", "v:0",
    "-show_entries", "stream=nb_read_frames",
    "-of", "csv=p=0",
    src,
  ]);
  return Number.parseInt(stdout.trim(), 10) || 1;
}

async function main() {
  await mkdir(DIR, { recursive: true });
  let srcBytes = 0;
  let outBytes = 0;

  for (const { name, webm: webmCrf, mp4: mp4Crf } of SOURCES) {
    const src = path.join(SRC_DIR, `${name}.gif`);
    srcBytes += (await stat(src)).size;
    const n = await frames(src);

    // The poster, and for a still the whole asset: the first frame, WebP.
    const poster = path.join(DIR, `${name}.webp`);
    await writeFile(
      poster,
      await sharp(await readFile(src), { animated: false }).webp({ quality: 82, effort: 6 }).toBuffer(),
    );
    outBytes += (await stat(poster)).size;

    if (n <= 1) {
      console.log(`${name}: 1 frame, still only  -> ${kb((await stat(poster)).size)}`);
      continue;
    }

    // VP9 first: it is what Chromium decodes, and it is the smaller file.
    const webm = path.join(DIR, `${name}.webm`);
    await run("ffmpeg", [
      "-y", "-v", "error",
      "-i", src,
      "-an",
      "-c:v", "libvpx-vp9", "-crf", String(webmCrf), "-b:v", "0",
      "-pix_fmt", "yuv420p",
      "-row-mt", "1",
      webm,
    ]);
    // And H.264 for the browsers that will not take VP9. `+faststart` puts the
    // moov atom first so the first frame decodes before the file has landed.
    const mp4 = path.join(DIR, `${name}.mp4`);
    await run("ffmpeg", [
      "-y", "-v", "error",
      "-i", src,
      "-an",
      "-c:v", "libx264", "-crf", String(mp4Crf), "-preset", "slow",
      "-pix_fmt", "yuv420p",
      "-movflags", "+faststart",
      mp4,
    ]);
    const w = (await stat(webm)).size;
    const m = (await stat(mp4)).size;
    outBytes += w + m;
    console.log(`${name}: ${n} frames -> webm ${kb(w)}, mp4 ${kb(m)}, poster ${kb((await stat(poster)).size)}`);
  }

  console.log(`\nsources ${kb(srcBytes)} -> outputs ${kb(outBytes)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
