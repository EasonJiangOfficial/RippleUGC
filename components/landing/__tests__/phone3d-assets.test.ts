/**
 * THE PHONE'S BYTES: ONE FETCH EACH, AND NONE OF THEM THE WRONG FILE.
 *
 * Two defects this pins shut, both measured 2026-09-04 on the dev server:
 *
 *  1. `pickScreen` appended a `<link rel=preload as=video>` beside a
 *     `<video preload="auto">`, so the recording was fetched TWICE in one run
 *     of three. The link also named the mp4 unconditionally while `src` could
 *     be the webm, so a VP9-only browser touched 5.5 MB it could not decode.
 *  2. The fallback screen texture pulled 9 raw `inspiration/*.jpg` — 493 KB
 *     at mount on every visit, including the ones where the recording lands
 *     and the stills are never seen.
 */

import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const SRC = fs.readFileSync(
  path.join(process.cwd(), "components/landing/Phone3D.tsx"),
  "utf8",
);

/** The file with every comment stripped — the notes quote the forbidden
 *  strings, which is exactly what they are there to explain. */
const CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("the phone asks for each file once", () => {
  it("appends no rel=preload link for the recording", () => {
    expect(CODE).not.toMatch(/rel\s*=\s*["']preload["']/);
    expect(CODE).not.toMatch(/as\s*=\s*["']video["']/);
  });

  it("probes the source it will actually load, not always the mp4", () => {
    // The pick has to come BEFORE the HEAD, or the probe and the load name
    // different files.
    const pick = SRC.indexOf('avc1.640028');
    const head = SRC.indexOf('fetch(src, { method: "HEAD" })');
    expect(pick).toBeGreaterThan(-1);
    expect(head).toBeGreaterThan(pick);
  });

  it("uses VP9 when MP4 container support exists but the recording codec is unsupported", () => {
    const body = SRC.slice(SRC.indexOf("async function pickScreen()"));
    const expression = body.match(/const src = (.+);/)?.[1];
    expect(expression).toBeTruthy();
    const choose = new Function("video", "SCREEN_SRC", "SCREEN_WEBM", `return ${expression}`);
    const vp9Only = { canPlayType: (type: string) => type === "video/mp4" ? "maybe" : "" };
    expect(choose(vp9Only, "recording.mp4", "proxy.webm")).toBe("proxy.webm");
    const h264 = { canPlayType: () => "probably" };
    expect(choose(h264, "recording.mp4", "proxy.webm")).toBe("recording.mp4");
  });

  it("still asks for the bytes early enough to scrub", () => {
    // `preload="auto"` is what makes the first seek land. Dropping it to
    // "metadata" would trade one duplicate fetch for a stalled scrub.
    expect(SRC).toContain('video.preload = "auto"');
  });
});

describe("the fallback reels come off the hero's own tiles", () => {
  it("points the reel directory at the 2x webp tiles", () => {
    expect(SRC).toContain('const REEL_DIR = "/landing/inspiration/tiles/2x"');
    expect(SRC).toContain('file.replace(/\\.jpg$/, ".webp")');
  });

  it("has every reel still on disk as a webp", () => {
    const files = [...SRC.matchAll(/\["(\d{2})\.jpg",/g)].map((m) => m[1]);
    expect(files.length).toBe(9);
    const missing = files.filter(
      (f) =>
        !fs.existsSync(
          path.join(process.cwd(), "public/landing/inspiration/tiles/2x", `${f}.webp`),
        ),
    );
    expect(missing).toEqual([]);
  });

  it("is less than half the weight of the jpgs it replaces", () => {
    const files = [...SRC.matchAll(/\["(\d{2})\.jpg",/g)].map((m) => m[1]);
    const size = (dir: string, ext: string) =>
      files.reduce(
        (s, f) =>
          s + fs.statSync(path.join(process.cwd(), dir, `${f}${ext}`)).size,
        0,
      );
    // Measured: 493,202 -> 228,552 bytes.
    expect(size("public/landing/inspiration/tiles/2x", ".webp")).toBeLessThan(
      size("public/landing/inspiration", ".jpg") / 2,
    );
  });
});

describe("the fallback screen draws the stills it loaded", () => {
  it("redraws the moment a still lands, not only when the feed steps", () => {
    // Measured 2026-09-04, recording blocked, scrollY 12000: steps 0, draws 2,
    // images complete 000000000. `step()` runs from ONE branch of the frame
    // loop (the ribbon's) while the same canvas is on the glass in every
    // phase whenever there is no recording, so marking `last` stale bought
    // nothing and the screen stayed the blank grey it was built with.
    const at = CODE.indexOf("im.onload = () => {");
    expect(at).toBeGreaterThan(-1);
    const body = CODE.slice(at, CODE.indexOf("};", at));
    expect(body).toContain("this.redraw()");
  });

  it("uploads the canvas on every draw path, load and step alike", () => {
    const at = CODE.indexOf("private redraw()");
    expect(at).toBeGreaterThan(-1);
    expect(CODE.slice(at, at + 200)).toContain("this.texture.needsUpdate = true");
    // `step()` goes through the same door.
    const step = CODE.indexOf("step(target: number, dt: number)");
    expect(CODE.slice(step, at)).toContain("this.redraw();");
  });
});

describe("the phone mounts late and hands over cleanly", () => {
  const LANDING = fs.readFileSync(
    path.join(process.cwd(), "app/LandingClient.tsx"),
    "utf8",
  );
  const STATEMENT = fs.readFileSync(
    path.join(process.cwd(), "components/landing/StatementWaves.tsx"),
    "utf8",
  );

  it("mounts near any phone section after idle, including a jump past the statement", () => {
    expect(LANDING).toContain("const phoneNear = (statementNear || phoneSectionNear) && idle;");
    expect(LANDING).toContain('document.querySelectorAll("#word-stack, [data-brand-ribbon]")');
    expect(LANDING).toContain("{phoneNear && <Phone3D />}");
    expect(LANDING).toContain("useNearViewport(statementRef, 1.5)");
    const downstreamGate = LANDING.slice(LANDING.indexOf("const [phoneSectionNear"), LANDING.indexOf("const [idle"));
    expect(downstreamGate).toContain('typeof IntersectionObserver === "undefined"');
    expect(downstreamGate).toContain("setPhoneSectionNear(true)");
  });

  it("gives that gate a box with area to observe", () => {
    // A zero-area target is reported as intersecting by Chrome and the phone
    // does mount, but every frame of the 3D phone hangs on that one reading.
    // `h-px -mb-px` is one real pixel that takes up no room.
    expect(LANDING).toMatch(/ref=\{statementRef\}[^/>]*className="h-px -mb-px"/);
  });

  it("holds the sticker until the 3D phone's first frame, not until the scroll", () => {
    // Measured on the baseline with the phone's assets clamped to Fast 3G:
    // at the hand-off `data-phone3d` was unset AND the sticker was at
    // opacity 0 — nothing at all in the slot.
    expect(STATEMENT).toContain("hidden={phoneHidden && phone3dLive}");
  });
});
