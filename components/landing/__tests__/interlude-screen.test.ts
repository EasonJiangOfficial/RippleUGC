/**
 * THE INTERLUDES' SOURCE GUARDS — the water fills the PHONE, and the owner's
 * three paragraphs ship as he wrote them.
 *
 * Owner, 2026-09-04, rejecting the first version's placement: *"this should be
 * on the phone not a separate overlay, these feature paragraphs should be on
 * the phone"*. The brief itself never changed: *"a dark overlay that starts
 * from the bottom going up till the entire screen is kind of dark, with the
 * paragraph in white text over it… The overlay goes down like the wave, like
 * water draining."*
 *
 * Source guards, not a render: the composite is a 2D canvas painted into a
 * WebGL texture on a `useScroll`-driven 1100svh track, and jsdom has neither a
 * scroll position nor a GL context. The arithmetic is proved in
 * `word-stack-motion.test.ts`; this file pins what the pixels are made of and
 * that the viewport overlay is gone for good.
 *
 * Paths resolve from `process.cwd()`, never `import.meta.url`: this repo's
 * checkout path contains spaces and a file:// URL mangles them.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { landing as enLanding } from "../../../lib/i18n/en/landing";
import { landing as hiLanding } from "../../../lib/i18n/hi/landing";
import { landing as idLanding } from "../../../lib/i18n/id/landing";
import { landing as tlLanding } from "../../../lib/i18n/tl/landing";
import { landing as urLanding } from "../../../lib/i18n/ur/landing";

// Indexed by the keys this file composes, so the flat records are what is read.
const en: Record<string, string> = enLanding;
const hi: Record<string, string> = hiLanding;
const id: Record<string, string> = idLanding;
const tl: Record<string, string> = tlLanding;
const ur: Record<string, string> = urLanding;
import { WORD_STACK_INTERLUDES } from "../word-stack-motion";

const read = (f: string) => readFileSync(join(process.cwd(), "components/landing", f), "utf8");
const strip = (s: string) =>
  s
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");

const stack = strip(read("WordStack.tsx"));
const phone = strip(read("Phone3D.tsx"));
/** The composite lives in the phone's screen-texture pipeline. */
const screen = phone.slice(phone.indexOf("const INTERLUDE = {"), phone.indexOf("async function pickScreen"));

describe("the water fills the phone, not the viewport", () => {
  it("has no viewport overlay left anywhere", () => {
    // The rejected shape: a portalled fixed layer over the whole frame.
    expect(existsSync(join(process.cwd(), "components/landing/WordStackInterlude.tsx"))).toBe(false);
    expect(stack).not.toContain("WordStackInterlude");
    expect(stack).not.toMatch(/fixed inset-0 z-\[45\]/);
    expect(phone).not.toContain("createPortal");
  });

  it("paints the interlude into the phone's own screen texture", () => {
    expect(screen).toContain("class InterludeScreen");
    // The recording's own frame size, so the paused frame is drawn 1:1 and
    // the composite lands in the pixels the video texture occupied.
    expect(screen).toMatch(/W: 720/);
    expect(screen).toMatch(/H: 1566/);
    expect(screen).toContain("THREE.CanvasTexture");
    expect(screen).toContain("ctx.drawImage(video");
    // It is the glass's texture, chosen by the pose, not a second layer.
    expect(phone).toContain("interludeScreen.texture");
    expect(phone).toContain("interlude: k,");
  });

  it("is the seabed's navy read from the token, opaque, and the ink is its white", () => {
    expect(screen).toContain('getPropertyValue("--loud")');
    expect(screen).toContain('getPropertyValue("--loud-text")');
    // The overlay was 0.92 so the words behind it showed through. On the glass
    // there is nothing behind worth showing: at 0.92 the recording's timeline
    // ghosted up through the water and it read as a dimmed video.
    expect(screen).toContain("ALPHA: 1,");
    expect(screen).not.toMatch(/bg-(?:slate|gray|zinc|neutral|blue|indigo)-\d/);
  });

  it("roughens the glass as the water rises, so the key light stops mirroring", () => {
    // Measured on the first capture pass: at the tuned roughness the two key
    // lights lay a specular sweep across the top half, which over near-black
    // water IS the picture — the navy read as pale grey-lavender.
    expect(phone).toContain("SCREEN_ROUGHNESS = { dry: 0.3, wet: 0.98 }");
    expect(phone).toContain("roughness: SCREEN_ROUGHNESS.dry");
    expect(phone).toContain("mat.specularIntensity = compact ? 0 : 1;");
    // Ramped by the water's own cover: a pure map of scroll, reversible.
    expect(phone).toMatch(/const wet = compact \? 1 : inInterlude \? interludeWater\(p\.interludeQ \?\? 0\) : 0;/);
  });

  it("rises with the flood's own crest — imported, not copied — turned to run horizontally", () => {
    expect(phone).toMatch(/import \{[\s\S]*?floodEdgePath[\s\S]*?\} from "\.\/word-stack-motion"/);
    expect(phone).toMatch(/import \{[\s\S]*?floodEdgeLine[\s\S]*?\} from "\.\/word-stack-motion"/);
    expect(phone).not.toContain("function floodEdgePath");
    expect(screen).toContain("floodEdgePath(phase)");
    expect(screen).toContain("floodEdgeLine(phase)");
    // The mobile flood's transpose, as a matrix baked into the Path2D:
    // x' = (W/1000)·y, y' = (crest/120)·x. One geometry, two axes.
    expect(screen).toContain("new DOMMatrix([0, crest / 120, W / 1000, 0, 0, top - crest])");
  });

  it("fills the crest and the body as ONE path, so the join cannot show", () => {
    // Two 0.92 fills overlapping composite twice and draw a darker hairline
    // along the join; one path filled once cannot.
    expect(screen).toMatch(/body\.addPath\(new Path2D\(floodEdgePath\(phase\)\), m\);\s*body\.rect\(/);
    expect((screen.match(/ctx\.fill\(/g) ?? []).length).toBe(1);
  });

  it("is a pure map of scroll: the three curves read per frame, nothing latched", () => {
    for (const fn of ["interludeWater(q)", "interludeTextOpacity(q)", "interludeTextRise(q)"]) {
      expect(screen).toContain(fn);
    }
    expect(screen).not.toContain("setTimeout");
    expect(screen).not.toContain("requestAnimationFrame");
    expect(screen).not.toContain("performance.now");
  });

  it("draws the type in Inter, loaded before it measures, on the logical margin", () => {
    // DESIGN.md, "Type": Inter is the one sans, and the token holds the real
    // (hashed) family name next/font writes.
    expect(screen).toContain('getPropertyValue("--font-inter")');
    // `ctx.font` does not load a face: an unloaded Inter measures differently
    // and would wrap the paragraph at the wrong width.
    expect(screen).toContain("document.fonts.load(f)");
    expect(screen).toContain('ctx.textAlign = "start"');
    expect(screen).toContain('ctx.direction = this.rtl ? "rtl" : "ltr"');
    expect(screen).toContain("MARGIN: 60");
    expect(screen).toContain("MEASURE: 30");
  });

  it("holds the footage: the phone scrubs the plateaued timeline and withdraws its hit box", () => {
    expect(phone).toContain("t: videoTimeForTrack(track)");
    expect(phone).toContain("interactive: k < 0");
    expect(phone).not.toContain("videoTimeForProgress(contentProgress(");
  });

  it("keeps the copy reachable without a canvas: sr-only in the DOM, still panels for reduced motion", () => {
    expect(stack).toContain('<div className="sr-only">');
    expect(stack).toContain("WORD_STACK_INTERLUDES.map(({ key }) =>");
    expect(stack).toContain('background: "var(--loud)"');
  });
});

describe("the three paragraphs are the owner's, verbatim", () => {
  /**
   * Owner, 2026-09-04 — his voice, every word, spelling and punctuation
   * kept. No em dashes (the copy guard would catch one; this pins the text).
   */
  const VERBATIM: Record<string, [string, string]> = {
    ideation: [
      "Ripple Ideation",
      "Wanna stop doomscrolling to find ideas? Ripple has a library of viral ugc formats, videos, and creators that refreshes everyday with auto generated scripts, making it easy to find viral videos in your ugc deal, niche, or test different formats.",
    ],
    editing: [
      "Ripple Auto Editing",
      "I know you’re lying on your bed editing videos and then it ends up taking you hours. That was literally me 4 months ago. You know you’re wasting hella time but you keep doing it. Say goodbye to that shi. Ripple has a network of editors that specialize in UGC. Just send them your clips, other resources, and a reference video and they’ll get it to you within 24 hours.",
    ],
    // ⬅️ 2026-10-21: was "Ripple Auto Warmup + Posting". Boosted (phone)
    // posting has ended, so the owner's opening stays and the phone-farm and
    // warm-up claims are gone.
    posting: [
      "Ripple Auto Posting",
      "Can I kick you in the balls? Oh.. no? Well why are you letting UGC do that to you then. I know you’re spending hella time posting everyday. TikTok, instagram, YouTube, and now Facebook toooo? Why tf do I have to post brainrot to these boomers?? Anyways, Ripple schedules your videos and auto-posts them to every platform for you, so you can get back to filming.",
    ],
  };

  it("ships in English exactly as written, in the scroll order", () => {
    expect(WORD_STACK_INTERLUDES.map((i) => i.key)).toEqual(Object.keys(VERBATIM));
    for (const [key, [heading, body]] of Object.entries(VERBATIM)) {
      expect(en[`wordStack.interlude.${key}.heading`]).toBe(heading);
      expect(en[`wordStack.interlude.${key}.body`]).toBe(body);
      expect(body).not.toContain("—");
    }
  });

  it("has a translation in all four other locales, and none is the English", () => {
    for (const [name, cat] of Object.entries({ hi, id, tl, ur })) {
      for (const key of Object.keys(VERBATIM)) {
        for (const part of ["heading", "body"]) {
          const k = `wordStack.interlude.${key}.${part}`;
          expect(cat[k], `${name} ${k}`).toBeTruthy();
          if (part === "body") expect(cat[k], `${name} ${k}`).not.toBe(en[k]);
          expect(cat[k]).not.toContain("—");
        }
      }
    }
  });
});
