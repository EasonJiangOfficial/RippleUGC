/**
 * THE PICTURE ON EACH FEATURE SCREEN: the bytes, and how the composite gets them.
 *
 * Owner, 2026-09-04: *"add images to th phone feature explanaiton screens,
 * [image] this is for inspo, [image] this is for auto editing, [image] is for
 * auto warmup and posting"*.
 *
 * Source guards plus the files on disk, for the same reason
 * `interlude-screen.test.ts` is: the composite is a 2D canvas painted into a
 * WebGL texture on a scrubbed 1100svh track, and jsdom has neither a scroll
 * position nor a GL context. What can be pinned here is that the three assets
 * exist in the formats the element asks for, that nothing ships as the GIF it
 * came from, and that the elements are made late, played only while their
 * interlude is open, and are not a second canvas.
 *
 * Paths resolve from `process.cwd()`, never `import.meta.url`: this repo's
 * checkout path contains spaces and a file:// URL mangles them.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { WORD_STACK_INTERLUDES } from "../word-stack-motion";

const DIR = join(process.cwd(), "public/landing/interludes");
const phone = readFileSync(join(process.cwd(), "components/landing/Phone3D.tsx"), "utf8");
/** The file with its comments stripped: they quote the strings under test. */
const CODE = phone.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** The media set's own body. It is built with no constructor at all. */
const MEDIA_SET = CODE.slice(
  CODE.indexOf("class InterludeMediaSet"),
  CODE.indexOf("class InterludeScreen"),
);

const head = (file: string, n: number) => [...readFileSync(join(DIR, file)).subarray(0, n)];

/** The three, in the order the interludes run. `posting` covers warmup + posting. */
const ASSETS = [
  { file: "ideation", key: "ideation", animated: true },
  // Owner, 2026-09-05: "replace this on editing with the old one and use this
  // gif on the auto warmup and posting" — the flame moved to `posting` and
  // `editing` is the earlier still again, so it is the WebP and nothing else.
  { file: "editing", key: "editing", animated: false },
  { file: "posting", key: "warmupPosting", animated: true },
] as const;

describe("the three feature pictures are on disk, in the formats the element asks for", () => {
  it("is one asset per interlude, in scroll order", () => {
    expect(WORD_STACK_INTERLUDES.map((i) => i.key)).toEqual(ASSETS.map((a) => a.key));
    // The table in the composite names the same three files, in the same order.
    const table = phone.slice(phone.indexOf("const INTERLUDE_MEDIA = ["));
    for (const [i, a] of ASSETS.entries()) {
      const at = table.indexOf(`file: "${a.file}"`);
      expect(at, a.file).toBeGreaterThan(-1);
      if (i > 0) expect(at).toBeGreaterThan(table.indexOf(`file: "${ASSETS[i - 1].file}"`));
      expect(table.slice(at, at + 120)).toContain(`animated: ${a.animated}`);
    }
  });

  it("has a poster for all three and a video for each one that moves", () => {
    for (const { file, animated } of ASSETS) {
      // RIFF....WEBP: the poster, and for the still the whole asset.
      expect(head(`${file}.webp`, 4), file).toEqual([0x52, 0x49, 0x46, 0x46]);
      expect(head(`${file}.webp`, 12).slice(8), file).toEqual([0x57, 0x45, 0x42, 0x50]);
      for (const ext of ["webm", "mp4"]) {
        expect(existsSync(join(DIR, `${file}.${ext}`)), `${file}.${ext}`).toBe(animated);
      }
      if (!animated) continue;
      // EBML, and an ISO base-media `ftyp` box at offset 4.
      expect(head(`${file}.webm`, 4), file).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
      expect(String.fromCharCode(...head(`${file}.mp4`, 8).slice(4)), file).toBe("ftyp");
    }
  });

  it("ships no GIF at all (sources live outside public/), and stays under 1 MB all in", () => {
    const gifs = readdirSync(DIR).filter((f) => f.endsWith(".gif"));
    expect(gifs).toEqual([]);
    // The sources sit beside the outputs so the build script is reproducible.
    for (const { file } of ASSETS) expect(existsSync(join(process.cwd(), "assets", "landing", "interludes", `${file}.gif`))).toBe(true);
    expect(existsSync(join(DIR, "src"))).toBe(false);
    const bytes = (dir: string): number =>
      readdirSync(dir, { withFileTypes: true }).reduce(
        (s, e) => s + (e.isDirectory() ? bytes(join(dir, e.name)) : statSync(join(dir, e.name)).size),
        0,
      );
    expect(bytes(DIR)).toBeLessThan(1024 * 1024);
  });

  it("regenerates from those sources with one script", () => {
    const build = readFileSync(join(process.cwd(), "scripts/build-landing-interludes.mts"), "utf8");
    expect(build).toContain("libvpx-vp9");
    expect(build).toContain("libx264");
    expect(build).toContain("+faststart");
    expect(build).toContain(".webp({ quality: 82");
  });
});

describe("the composite loads them late and only plays the open one", () => {
  it("creates nothing until an interlude asks for it", () => {
    // The elements are made inside the per-frame lookup, not in a constructor
    // or at module scope: at page load the recording and the model are what
    // decide whether the phone appears at all.
    const cls = MEDIA_SET;
    const make = cls.slice(cls.indexOf("private make("), cls.indexOf("at(k: number)"));
    expect(make).toContain("document.createElement(\"video\")");
    expect(make).toContain("new Image()");
    expect(cls).toMatch(/media = this\.make\(k\);/);
    expect(cls).not.toContain("constructor");
  });

  it("asks for the webm where it can, the mp4 otherwise, and only metadata", () => {
    expect(CODE).toContain('v.canPlayType("video/webm; codecs=vp9") ? "webm" : "mp4"');
    expect(CODE).toContain('v.preload = "metadata"');
    expect(CODE).toContain("v.muted = true");
    expect(CODE).toContain("v.loop = true");
    expect(CODE).toContain("v.playsInline = true");
  });

  it("pauses the one that just closed, every frame, inside a window or not", () => {
    expect(MEDIA_SET).toMatch(/if \(k !== this\.live\) \{[\s\S]*?was\.pause\(\);/);
    expect(CODE).toContain("interludeMedia.at(inInterlude ? k : -1)");
    // And releases the bytes when the scene goes away.
    expect(CODE).toContain("interludeMedia.dispose()");
  });

  it("adds no canvas and no second GL context", () => {
    // Two, and the same two as before: the fallback reels and the interlude
    // composite. The pictures are `<video>`/`Image`, drawn into that texture.
    expect((CODE.match(/createElement\("canvas"\)/g) ?? []).length).toBe(2);
    expect((CODE.match(/new THREE\.WebGLRenderer/g) ?? []).length).toBe(1);
  });
});

describe("the box is a card on the water, above the heading", () => {
  const screen = CODE.slice(CODE.indexOf("const INTERLUDE = {"), CODE.indexOf("async function pickScreen"));

  it("is the content column at 16:10, drawn before the type and rising with it", () => {
    expect(screen).toContain("MEDIA_ASPECT: 16 / 10");
    expect(screen).toContain("const boxH = media ? Math.round(wide / INTERLUDE.MEDIA_ASPECT) : 0;");
    // One block: the box, the gap and the type are centred together, so the
    // paragraph keeps its optical centre and cannot run off the glass.
    expect(screen).toContain("const block = lead + head.length * hl + INTERLUDE.GAP + body.length * bl;");
    expect(screen).toContain("if (media) this.drawMedia(media, MARGIN, top, wide, boxH);");
    // It rides the paragraph's own opacity, so it arrives and leaves with it.
    expect(screen).toMatch(/ctx\.globalAlpha = opacity;\s*\n\s*if \(media\)/);
  });

  it("takes its corner from --radius-card and nothing else", () => {
    expect(screen).toContain('getPropertyValue("--radius-card")');
    expect(screen).toContain("ctx.roundRect(x, y, w, h, this.radius)");
    expect(screen).not.toMatch(/borderRadius|rounded-/);
  });

  it("carries the 1px white hairline that makes it read as a card", () => {
    expect(screen).toContain('ctx.strokeStyle = "rgba(255,255,255,0.12)"');
    expect(screen).toContain("ctx.lineWidth = INTERLUDE.CSS_PX");
  });

  it("crops object-cover at each picture's own focal point, never past its edges", () => {
    // The still's caption sat half under the bottom edge at centre; 0.6 brings
    // it up whole. (Was 0.58 for the pirate, who left with the 09-05 swap.)
    expect(screen).toContain("const s = Math.max(w / sw, h / sh);");
    expect(screen).toContain("const dy = Math.min(y, Math.max(y + h - dh, y + h / 2 - media.focal * dh));");
    expect(screen).toMatch(/focal: 0\.6/);
  });

  it("draws nothing until the element has a frame to give", () => {
    expect(screen).toContain("el.readyState >= 2 : el.complete");
    expect(screen).toContain("if (ready && sw > 0 && sh > 0)");
  });
});
