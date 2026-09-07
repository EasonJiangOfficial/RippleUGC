"use client";

/**
 * THE ONE REAL 3D PHONE.
 *
 * Owner, 2026-09-03, after two rounds of a CSS-3D phone: *"the phone is
 * spinning right now and it doesn't look 3D at all. Figure out a method to
 * make it 3D. Maybe use WebGL…"*, *"I need the phone to be actually 3D… You
 * need to probably use a 3D component or something."*, and the target: an
 * iPhone 15 in blue — powder-blue satin back, two diagonal cameras in a
 * rounded-square bump, aluminium rails, black glass front with the Dynamic
 * Island.
 *
 * ═══ ONE CANVAS, FIXED, ABOVE THE PAGE ═════════════════════════════════════
 * The phone crosses three sections (the statement's sticker → the word
 * stack's scene → the ribbon's axis), so it cannot live inside any of them. It
 * is one three.js scene in one full-viewport `position: fixed` canvas at
 * `z-40`: above every section (the word stack isolates itself at `z-0`), below
 * the nav (`z-50`), and below the ribbon's near-half band canvas (`z-41`,
 * fixed while that frame is pinned) — which is how the band swirls AROUND it.
 * The canvas is `pointer-events: none`; a small hit box follows the phone
 * during the ribbon so it can be dragged (see `useDragSpin`).
 *
 * ═══ UNITS ARE CSS PIXELS ══════════════════════════════════════════════════
 * A perspective camera whose field of view is chosen so that the z=0 plane
 * maps 1 unit to 1 CSS pixel, with the origin at the viewport centre. That is
 * what lets the phone land EXACTLY on a DOM element's rect: position it at the
 * rect's centre, size it to the rect's height, done. The camera distance is
 * `PERSPECTIVE_PX`, the same 1600px the DOM scenes used, so the foreshortening
 * of a tilted phone here matches what a `perspective: 1600px` element gives.
 *
 * ═══ THE MODEL ═════════════════════════════════════════════════════════════
 * Built here from primitives so the site ships no licensed asset: an extruded
 * rounded-rect body with bevelled rails, a satin back panel with a subtle
 * noise map, a rounded-square camera bump with two sapphire lenses, a black
 * glass front with the island cut, and the SCREEN — a rounded plane carrying
 * a `VideoTexture` scrubbed by scroll. A licensed GLB is a drop-in: put it at
 * `public/landing/devices/iphone15.glb` and `loadModel` swaps the body for it
 * (screen plane and timeline unchanged). No such file is shipped.
 *
 * ═══ THE TIMELINE IS A PURE MAP OF scrollY ═════════════════════════════════
 * Measured from the DOM at mount and on resize (section tops and heights),
 * read per frame (the DOM phones' viewport rects, because they sit inside
 * pinned stages). Reversible; no timers except the levitation clock. Reduced
 * motion mounts nothing — the DOM scenes stand still on their own.
 *
 *   1. STATEMENT → SCENE   the sticker (`[data-phone-sticker]`) hands over:
 *                          from its rect and angle, one turn about Y, up to
 *                          the word stack's first scene phone, arriving as the
 *                          stage pins. The DOM phone takes over there.
 *   2. WORD STACK          parked on the left panel, the recording scrubbed
 *                          by the words' progress. ⚠️ IT PAUSES THREE TIMES:
 *                          `videoTimeForTrack` runs through the plateaued
 *                          content timeline, so across each interlude
 *                          (`WORD_STACK_INTERLUDES`) `currentTime` is frozen
 *                          on the frame it reached and resumes from that
 *                          frame — owner: *"obviously the footage pauses when
 *                          this overlay thing starts."* THE WATER FILLS THIS
 *                          SCREEN, NOT THE VIEWPORT: `InterludeScreen`
 *                          composites the paused frame, the dark navy water
 *                          rising on the flood's own crest, and the paragraph
 *                          in white, into the 720x1566 screen texture. Owner,
 *                          rejecting the first version: *"this should be on
 *                          the phone not a separate overlay, these feature
 *                          paragraphs should be on the phone"*. The hit box is
 *                          withdrawn while the water is up, so the phone
 *                          ignores the pointer.
 *   3. EXIT                the words have cleared (see `WORD_STACK_FLOOD`), then
 *                          the phone lifts off the last scene's rect and tumbles
 *                          to the viewport centre while the flood runs behind
 *                          it — the flood is the section's own SVG, under this
 *                          canvas — settling at `REST` as the ribbon pins.
 *   4. RIBBON              levitates, plays the reels, spins under the pointer;
 *                          over the last stretch of the track it keeps turning
 *                          and drops out of the bottom of the viewport before
 *                          the checkerboard pins.
 *
 * ═══ THE SCREEN VIDEO ══════════════════════════════════════════════════════
 * `public/landing/devices/phone-screen.mp4` — the owner's recording of a real
 * iPhone (saved grid → home → Instagram → reels). It is SCRUBBED, never
 * played: `currentTime` follows the timeline and the texture updates when a
 * frame lands. `SCREEN_CUES` says which second each beat is on.
 *
 * ⚠️ THE KEYFRAME SPACING IS A CORRECTNESS PROPERTY, NOT A SIZE KNOB.
 * A seek can only paint once the decoder reaches a keyframe at or before the
 * target, so the distance between keyframes is the worst-case cost of one
 * scroll frame. Measured on production 2026-09-07, after a size pass had
 * re-encoded this file: **10 keyframes across 23.03s, with no keyframe at all
 * between 3.733s and 10.333s.** That 6.6s hole is the whole reel sequence
 * (`SCREEN_CUES.reels` 2.4 → `.end` 10.5), so every scroll into it asked the
 * browser to rebuild ~198 inter-frames from one keyframe; mid-scroll it could
 * not finish and painted the partial reconstruction. The owner saw the phone
 * as horizontal colour bands.
 *
 * The encode below is the fix, and it is SMALLER than the file it replaced
 * (4.35 MB vs 5.54 MB) because it also drops the 12.5s the cues never reach:
 *
 *   ffmpeg -i in.mov -t 11 -vf scale=720:-2 -c:v libx264 -preset slow -crf 23 \
 *          -g 8 -keyint_min 8 -sc_threshold 0 -pix_fmt yuv420p \
 *          -movflags +faststart -an public/landing/devices/phone-screen.mp4
 *
 * ⬅️ `-g 1` (a keyframe on EVERY frame) is what this note used to prescribe.
 * It is 8.8 MB at the same crf — bigger than the broken file — for a texture
 * that paints ~320 CSS px wide. `-g 8` bounds a seek to eight frames (~2 ms of
 * decode) at 4.35 MB, which is the property that actually matters: a seek
 * never has far to walk. Raising that ceiling is a deliberate act; drifting
 * past it is the bug. Pinned by
 * `components/landing/__tests__/phone3d-screen-keyframes.test.ts`, which
 * parses the MP4's own sync-sample table — the docblock stated this invariant
 * before and nothing enforced it, which is exactly how it was lost.
 */

import { useEffect, useRef } from "react";
import { useReducedMotion } from "framer-motion";
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";

import { useEditorT } from "@/lib/i18n/useEditorLocale";
import {
  WORD_STACK_FLOOD,
  WORD_STACK_INTERLUDES,
  WORD_STACK_VIDEO,
  activeInterlude,
  floodEdgeLine,
  floodEdgePath,
  floodEdgePhase,
  floodProgress,
  interludeProgress,
  interludeTextOpacity,
  interludeTextRise,
  interludeWater,
  videoTimeForTrack,
} from "./word-stack-motion";

/** Camera distance in px — the DOM scenes' `perspective: 1600px`. */
const PERSPECTIVE_PX = 1600;

/** The phone's proportions — the Air model's own bounds (7.55 × 15.62 × 0.56). */
const ASPECT = 7.55 / 15.62;
const DEPTH = 0.56 / 7.55;
/** Corner radius of the body, as a fraction of its width. */
const CORNER = 0.15;
/** The screen's inset from the body edge, fraction of width. */
const BEZEL = 0.038;

/** Resting attitude in the ribbon, degrees. Matches the old DOM phone. */
const REST = { y: -7, z: 3 } as const;

/** The ribbon phone's height: a fraction of the viewport height. */
const RIBBON_HEIGHT = { wide: 0.66, compact: 0.52 } as const;
const COMPACT_MAX_WIDTH = 639;

/**
 * ⚠️ ON A NARROW VIEWPORT THE PHONE COMES FORWARD WHILE THE WATER IS UP, and
 * this is not decoration. Below `md` the word stack's panels stack, so the
 * scene phone is 40svh tall — about 230 CSS px at 375x812. The interlude's
 * paragraph is painted into a 1566px-tall texture, which at that size renders
 * the body face at under 4 CSS px: measured on the first 375 capture pass, and
 * unreadable. Growing the phone to this fraction of the viewport as the water
 * rises puts the same copy at ~10 CSS px, the size it reads at on the desktop
 * frame. It is ramped by the water's own cover, so it is a pure map of scroll,
 * it reverses on the way back up, and at cover 0 the phone is on the scene's
 * rect to the pixel — nothing moves outside a window.
 */
const INTERLUDE_PHONE_HEIGHT = 0.78;

/** Where in the ribbon's track the phone starts to leave. */
const RIBBON_EXIT_START = 0.84;

/**
 * The statement section's exit (its `data-statement-progress`) over which the
 * sticker becomes this phone and flies to the word stack's first scene: the
 * sticker hides at 0.02; the stack pins on the statement's plain tail from
 * ~0.6, so the phone is on the scene's rect by then and holds.
 */
const STICKER_HANDOFF = [0.02, 0.6] as const;
/**
 * The sticker is a photo of the Air's BACK, tilted in the artwork. Owner:
 * *"make sure the transition is really smooth from the sticker to the model
 * by using the same lighting."* So the 3D phone is drawn back-facing at the
 * sticker's pose from exit 0 — underneath the sticker, which fades out over
 * its first beat — and only then turns and travels. Tilt measured from the
 * artwork's alpha silhouette (principal axis, 9.9° from vertical) when
 * `data-rotate` is 0.
 */
const STICKER_TILT_DEG = -9.9;

/**
 * Seconds into the screen video where each beat lives. Placeholder values
 * for the placeholder file; retune against the real recording.
 */
const SCREEN_CUES = {
  /** Still on the saved grid while the phone is over the sticker/scene. */
  saved: 0,
  /** Home screen — reached as the phone lifts off the scene. */
  home: 1.2,
  /** Instagram open, first reel — reached as the phone settles at centre. */
  reels: 2.4,
  /** Last reel — reached as the exit begins. */
  end: 10.5,
} as const;

const SCREEN_SRC = "/landing/devices/phone-screen.mp4";
/** The VP9 proxy, for a browser that cannot decode the h264. */
const SCREEN_WEBM = "/landing/devices/phone-screen.webm";
/** Seconds of screen time per reel in the drawn feed. */
const REEL_SECONDS = (10.5 - 2.4) / 8;
/**
 * The model: "iPhone Air" by rtql8d on Sketchfab, CC BY 4.0 —
 * https://sketchfab.com/3d-models/iphone-air-66dd43c1660d430593a31652bd265531
 * (the file's asset.extras carry the same author/licence/source; keep them).
 * Shipped UNPACKED — model.gltf + model.bin + its textures as files — because
 * the site's CSP (`connect-src 'self' https:`, `img-src 'self' data: https:`)
 * refuses the blob: URLs GLTFLoader makes for textures embedded in a .glb;
 * as files they load from 'self'. `scripts` are not needed: the split was a
 * one-off (bufferView images → uri).
 * Owner, 2026-09-03: *"Use this file… It's the iPhone Air. I'm switching to
 * that instead of the 15."* Attribution is in the landing footer and DESIGN.md.
 */
const GLB_SRC = "/landing/devices/iphone-air/model.gltf";

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeInOut = (v: number) =>
  v < 0.5 ? 2 * v * v : 1 - Math.pow(-2 * v + 2, 2) / 2;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const deg = (d: number) => (d * Math.PI) / 180;

type Rect = { x: number; y: number; w: number; h: number };

/** A rounded rectangle centred on the origin, as a Shape. */
function roundedRect(w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x + w, y + h - r);
  s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
  s.lineTo(x + r, y + h);
  s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(x, y + r);
  s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}

/** ShapeGeometry with UVs normalised to the shape's own box. */
function shapePlane(w: number, h: number, r: number): THREE.BufferGeometry {
  const g = new THREE.ShapeGeometry(roundedRect(w, h, r), 24);
  const pos = g.attributes.position;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    uv[i * 2] = pos.getX(i) / w + 0.5;
    uv[i * 2 + 1] = pos.getY(i) / h + 0.5;
  }
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return g;
}


/**
 * The placeholder while the GLB loads (or if it is missing): a thin blue slab
 * with the island, the Air's silhouette, nothing more. The procedural iPhone
 * 15 that stood here was rejected — owner: *"it doesn't look like a real
 * phone still"* — and the real model is the one path now.
 */
function buildBody(): THREE.Group {
  const g = new THREE.Group();
  const h = 1;
  const w = h * ASPECT;
  const d = w * DEPTH;
  const r = w * CORNER;
  const slab = new THREE.Mesh(
    new THREE.ExtrudeGeometry(roundedRect(w, h, r), {
      depth: d * 0.6,
      bevelEnabled: true,
      bevelThickness: d * 0.2,
      bevelSize: d * 0.2,
      bevelSegments: 3,
      curveSegments: 24,
    }),
    new THREE.MeshPhysicalMaterial({ color: 0x9fb8d6, metalness: 0.7, roughness: 0.4 }),
  );
  slab.position.z = -d * 0.3;
  g.add(slab);
  const glass = new THREE.Mesh(
    shapePlane(w * 0.975, h * 0.988, r * 0.9),
    new THREE.MeshPhysicalMaterial({ color: 0x07090c, roughness: 0.05, clearcoat: 1 }),
  );
  glass.position.z = d / 2 + 0.0006;
  g.add(glass);
  return g;
}


/* 2026-09-04, owner: "what is this weird fake apple logo on top of the real
   one" — the mirror-dark logo decal that used to be laid over the model's own
   embossed mark is gone; the Air GLB carries the logo itself. */

/**
 * THE STICKER IS THE MODEL. Owner: *"the sticker for the iPhone obviously
 * does not match the iPhone 3D model beginning state… use a white border…
 * during the transition the code makes it so the white border shrinks until
 * basically it's just the phone and then the phone kind of starts spinning."*
 * An inverted hull — the model again, unlit white, back faces only, scaled
 * out — reads as a die-cut sticker edge from behind; `outline` in the pose
 * scales it from full to nothing.
 */
function stickerOutline(model: THREE.Object3D): THREE.Group {
  const hull = model.clone(true);
  const white = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.BackSide, toneMapped: false });
  hull.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    // Only the body and the back panel make the die-cut edge. The camera
    // parts' hulls poked through the lens as a white cap — owner: *"there's
    // this weird white circle"*.
    const name = (Array.isArray(m.material) ? m.material[0] : m.material).name.toLowerCase();
    if (/glass|satin_1/.test(name)) {
      m.visible = false;
      return;
    }
    m.material = white;
  });
  const g = new THREE.Group();
  g.add(hull);
  return g;
}

/**
 * How much of the room the glass gives back. `dry` is the tuned reflection the
 * recording is seen through; `wet` is the same glass with the interlude's
 * water behind it, where that reflection would be the brightest thing on the
 * screen. Ramped between the two by the water's own cover.
 *
 * ⚠️ NEITHER WET VALUE IS ZERO. Crossing clearcoat through 0 recompiles the
 * material's shader, which is a dropped frame in the middle of a scrub; 0.02
 * is visually nothing and stays on the same program.
 */
const SCREEN_ROUGHNESS = { dry: 0.3, wet: 0.98 } as const;
const SCREEN_CLEARCOAT = { dry: 0.25, wet: 0.02 } as const;
const SCREEN_ENVMAP = { dry: 0.12, wet: 0.01 } as const;

/**
 * The display: the texture as emission (a screen glows; a lit map would go
 * grey at an angle) under a clearcoat, so the room's highlight sweeps over
 * the glass as the phone turns. Used on the model's own front-glass mesh.
 */
function screenMaterial(tex: THREE.Texture): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color: 0x000000,
    emissive: 0xffffff,
    emissiveMap: tex,
    emissiveIntensity: 1,
    metalness: 0,
    // Softer than the body's glass: at 0.03 the key light landed on the
    // screen as one white blob that washed out a third of the picture
    // (measured on the word-stack frame). A slightly rougher coat keeps the
    // highlight sweep and lets the recording read under it.
    // …and softer again: the room's white ceiling still reflected over the
    // top quarter of the screen and hid the recording's status bar. Owner:
    // *"I should be able to see the time and all the stuff in the nav."*
    roughness: SCREEN_ROUGHNESS.dry,
    clearcoat: SCREEN_CLEARCOAT.dry,
    clearcoatRoughness: 0.4,
    envMapIntensity: SCREEN_ENVMAP.dry,
    toneMapped: false,
  });
}

/** Where the screen sits on the device, in units of the device's height. */
type ScreenSpec = { w: number; h: number; r: number; z: number };

/** The fallback slab's screen. */
const SLAB_SCREEN: ScreenSpec = {
  w: ASPECT * (1 - BEZEL * 2),
  h: 1 - BEZEL * 2 * ASPECT,
  r: ASPECT * (1 - BEZEL * 2) * 0.13,
  z: (ASPECT * DEPTH) / 2 + 0.0016,
};

/**
 * The screen: a rounded plane carrying `tex`, plus the cover glass over it —
 * a transmissive slab that carries the room's highlight as the phone turns.
 * Owner: *"even the 3D model doesn't look like it has glass on the front"*.
 */
function buildScreen(tex: THREE.Texture, spec: ScreenSpec): THREE.Group {
  const g = new THREE.Group();
  // The bezel: a true black inset a hair larger than the screen.
  const bezel = new THREE.Mesh(
    shapePlane(spec.w * 1.03, spec.h * 1.015, spec.r * 1.1),
    new THREE.MeshStandardMaterial({ color: 0x000000, roughness: 0.6 }),
  );
  bezel.position.z = spec.z - 0.0004;
  g.add(bezel);
  const screen = new THREE.Mesh(
    shapePlane(spec.w, spec.h, spec.r),
    new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }),
  );
  screen.position.z = spec.z;
  g.add(screen);
  const cover = new THREE.Mesh(
    shapePlane(spec.w * 1.03, spec.h * 1.015, spec.r * 1.1),
    new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      metalness: 0,
      roughness: 0.03,
      transmission: 1,
      thickness: 0.04,
      ior: 1.5,
      transparent: true,
      clearcoat: 1,
      clearcoatRoughness: 0.02,
      envMapIntensity: 2.0,
      depthWrite: false,
    }),
  );
  cover.position.z = spec.z + 0.0012;
  g.add(cover);
  return g;
}

/**
 * THE REELS, DRAWN. Owner: *"the images are supposed to be like swiping in
 * terms of the reels, right? On the 3D model it's just like cutting to the
 * new images. It's not swiping."* An offscreen canvas holds the current reel
 * and the next one as a vertical strip, translated by a spring-smoothed reel
 * position, so each reel SWIPES up like Instagram — snaps at the end, and
 * rubber-bands past the first and last. The caption, the rail and the island
 * are drawn on top. `<video>` takes over when the owner's recording lands at
 * `/landing/devices/phone-screen.mp4` (see `pickScreen`).
 */
/**
 * The stills are the hero's own 2x tiles (webp, at most 448x796), not the
 * source jpgs: the 9 raw jpgs were 493 KB fetched at mount on EVERY visit,
 * including the many where the recording lands a frame later and the stills
 * are never seen. The same 9 tiles are 229 KB.
 *
 * Resolution was not the reason to keep the jpgs. The screen canvas is
 * 540x1170, so `cover()` upscales anything under ~660px wide — and 8 of these
 * 9 sources are 480px or narrower, i.e. they were ALREADY being upscaled. Only
 * `52.jpg` (1080x1920, 175 KB on its own) loses real detail here, in a
 * fallback that the recording replaces, so it is not the picture anyone is
 * meant to study. The 2x tiles never upscale: `scripts/build-landing-tiles.mts`
 * caps a small source at its own size (see `__tests__/landing-tiles-guard`).
 */
const REEL_DIR = "/landing/inspiration/tiles/2x";
const REELS = [
  ["04.jpg", "rojeru_", "13.3M"],
  ["12.jpg", "alfonsostudy", "5.1M"],
  ["20.jpg", "jacob.scruggmp4", "3.0M"],
  ["28.jpg", "raga_here5", "1.4M"],
  ["36.jpg", "joe.investss", "435K"],
  ["44.jpg", "gabeknowsit", "208K"],
  ["52.jpg", "kenkive", "79K"],
  ["64.jpg", "savhacks0", "36K"],
  ["78.jpg", "buildingwmaria", "12K"],
] as const;

class ReelScreen {
  readonly texture: THREE.CanvasTexture;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly imgs: HTMLImageElement[];
  private pos = 0;
  private last = -1;
  static readonly W = 540;
  static readonly H = 1170;

  constructor() {
    this.canvas = document.createElement("canvas");
    this.canvas.width = ReelScreen.W;
    this.canvas.height = ReelScreen.H;
    this.ctx = this.canvas.getContext("2d")!;
    this.imgs = REELS.map(([file]) => {
      const im = new Image();
      im.decoding = "async";
      im.src = `${REEL_DIR}/${file.replace(/\.jpg$/, ".webp")}`;
      im.onload = () => {
        // ⚠️ THE STILL HAS TO PUSH ITSELF ONTO THE GLASS. Marking `last`
        // stale only helps if `step()` runs again, and `step()` is called
        // from ONE branch of the frame loop: the ribbon's, where
        // `p.screen === "reels"`. A visitor whose recording never arrives
        // sees this same canvas in every other phase (`videoTex ?? reelsTex`),
        // where nothing steps it, so the only draw it ever got was the
        // constructor's, with all nine images still in flight. Measured
        // 2026-09-04 at scrollY 12000 with the recording blocked: steps 0,
        // draws 2, images complete 000000000, i.e. the chrome over flat #111
        // and no photograph at all. So redraw on the spot instead.
        this.last = -1;
        this.redraw();
      };
      return im;
    });
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = false;
    this.draw();
  }

  /** Move toward `target` (a reel index, fractional) and redraw if it moved. */
  step(target: number, dt: number) {
    const max = REELS.length - 1;
    // Rubber-band: past the ends the target is pulled back toward the edge.
    const t = target < 0 ? target * 0.25 : target > max ? max + (target - max) * 0.25 : target;
    const k = 1 - Math.exp(-dt / 110);
    this.pos += (t - this.pos) * k;
    if (Math.abs(this.pos - this.last) < 0.0015) return;
    this.last = this.pos;
    this.redraw();
  }

  /** Draw the feed and hand the pixels to the GPU. */
  private redraw() {
    this.draw();
    this.texture.needsUpdate = true;
  }

  private cover(im: HTMLImageElement, y: number) {
    const { W, H } = ReelScreen;
    if (!im.complete || !im.naturalWidth) {
      this.ctx.fillStyle = "#111";
      this.ctx.fillRect(0, y, W, H);
      return;
    }
    const s = Math.max(W / im.naturalWidth, H / im.naturalHeight);
    const dw = im.naturalWidth * s;
    const dh = im.naturalHeight * s;
    this.ctx.drawImage(im, (W - dw) / 2, y + (H - dh) / 2, dw, dh);
  }

  private chrome(i: number, y: number) {
    const { W, H } = ReelScreen;
    const ctx = this.ctx;
    const grad = ctx.createLinearGradient(0, y + H * 0.62, 0, y + H);
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, "rgba(0,0,0,0.72)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, y + H * 0.62, W, H * 0.38);
    const [, handle, views] = REELS[Math.max(0, Math.min(REELS.length - 1, i))];
    ctx.fillStyle = "#fff";
    ctx.font = "600 27px Inter, system-ui, sans-serif";
    ctx.fillText(`@${handle}`, 24, y + H - 74);
    ctx.globalAlpha = 0.8;
    ctx.font = "400 22px Inter, system-ui, sans-serif";
    ctx.fillText(views, 24, y + H - 40);
    ctx.globalAlpha = 1;
    // The rail: heart, comment, share as simple marks.
    const rx = W - 44;
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#fff";
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(rx - 7, y + H - 190, 9, Math.PI, 0);
    ctx.arc(rx + 7, y + H - 190, 9, Math.PI, 0);
    ctx.lineTo(rx, y + H - 172);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.arc(rx, y + H - 128, 13, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(rx - 14, y + H - 66);
    ctx.lineTo(rx + 14, y + H - 78);
    ctx.lineTo(rx - 4, y + H - 52);
    ctx.closePath();
    ctx.fill();
  }

  private draw() {
    const { W, H } = ReelScreen;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, W, H);
    const i = Math.floor(this.pos);
    const frac = this.pos - i;
    const y0 = -frac * H;
    for (const [k, y] of [
      [i, y0],
      [i + 1, y0 + H],
    ] as const) {
      if (k < 0 || k >= REELS.length) {
        ctx.fillStyle = "#000";
        ctx.fillRect(0, y, W, H);
        continue;
      }
      this.cover(this.imgs[k], y);
      this.chrome(k, y);
    }
    // The scrub bar for the reel in view.
    ctx.fillStyle = "rgba(255,255,255,0.25)";
    ctx.fillRect(16, H - 12, W - 32, 4);
    ctx.fillStyle = "#fff";
    ctx.fillRect(16, H - 12, (W - 32) * frac, 4);
    // The island.
    ctx.fillStyle = "#000";
    ctx.beginPath();
    ctx.roundRect(W / 2 - 66, 22, 132, 36, 18);
    ctx.fill();
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   THE INTERLUDES, ON THE GLASS

   Owner, 2026-09-04, rejecting the first version's placement: *"this should be
   on the phone not a separate overlay, these feature paragraphs should be on
   the phone"*. His brief for the motion is unchanged: *"have a dark overlay
   appear going from the bottom up until it covers the entire screen. It's like
   a wave, like water filling the phone … with the paragraph in white text over
   it … For exiting … the text disappears. The overlay goes down like the wave,
   like water draining … the footage starting to play again. And obviously the
   footage pauses when this overlay thing starts."*

   ⚠️ SO THE WATER IS PAINTED INTO THE SCREEN TEXTURE, NOT OVER THE PAGE. This
   canvas is the recording's own frame size (720x1566), so the paused frame is
   drawn 1:1 and lands in exactly the pixels the `VideoTexture` occupied: the
   swap into and out of the composite happens at cover 0, where the composite
   IS the video frame, so there is nothing to jump. The words on the blue panel
   are never covered any more; only the phone goes under.

   ⛔ THE CREST IS THE FLOOD'S OWN CURVE, IMPORTED. `floodEdgePath` /
   `floodEdgeLine` are the exit flood's geometry, run through the same
   transpose the mobile flood uses (`matrix(0 1 1 0 0 0)`, here as a
   `DOMMatrix` baked into a `Path2D`) so it runs horizontally. One geometry,
   two axes, no second copy of the maths to drift.

   ⚠️ ONE FILL FOR THE WHOLE BODY. The crest region and the block below it are
   ONE `Path2D`, filled once at 0.92. Filling them separately double-composites
   the overlap and puts a darker hairline along the join — the DOM version's
   group-opacity problem, in canvas form.

   The whole thing is a pure map of scroll: `interludeWater`,
   `interludeTextOpacity` and `interludeTextRise` are read per frame from the
   raw track and nothing latches, so scrolling back up drains the water again.
   ═══════════════════════════════════════════════════════════════════════════ */

const INTERLUDE = {
  /** The recording's frame size — the paused frame is drawn without scaling. */
  W: 720,
  H: 1566,
  /** The crest band, as a fraction of the screen — the flood's own 15%. */
  CREST: 0.15,
  /** The type's inset from the glass, in texture px. */
  MARGIN: 60,
  HEADING: 44,
  HEADING_LEADING: 1.12,
  BODY: 26,
  BODY_LEADING: 1.5,
  /** Between the heading and the first body line. */
  GAP: 26,
  /** The measure, in characters of the body face. */
  MEASURE: 30,
  /**
   * One CSS pixel, in texture pixels. The 720x1566 canvas is shown on the
   * glass at roughly 0.45x on a 1440 viewport (the same measurement the text
   * rise is tuned to), so a hairline and a radius authored in CSS px have to
   * be scaled up to survive the trip onto the screen.
   */
  CSS_PX: 2.2,
  /** The media box above the heading: the content column, 16:10. */
  MEDIA_ASPECT: 16 / 10,
  /** Between the bottom of the box and the heading's first baseline. */
  MEDIA_GAP: 38,
  /**
   * The seabed's navy, OPAQUE.
   *
   * ⬅️ 0.92 -> 1 (2026-09-04). The viewport overlay was 0.92 so the words on
   * the blue panel showed faintly through the water. On the glass there is
   * nothing worth showing through: at 0.92 the recording's own timeline
   * thumbnails and tab bar ghosted up through the water and made the frame
   * read as a dimmed video rather than as water. Owner: *"until it covers the
   * entire screen"*.
   */
  ALPHA: 1,
} as const;

/** The heading and body of one interlude, already translated. */
type InterludeCopy = { heading: string; body: string };

/* ═══════════════════════════════════════════════════════════════════════════
   THE PICTURE ON EACH FEATURE SCREEN

   Owner, 2026-09-04: *"add images to th phone feature explanaiton screens,
   [image] this is for inspo, [image] this is for auto editing, [image] is for
   auto warmup and posting"*.

   ⚠️ THE SOURCES ARE GIFS AND NONE OF THEM SHIPS AS ONE. An `<img>` animates
   a GIF on its own clock, which `drawImage` cannot see, so the composite would
   paint the same first frame every tick. `scripts/build-landing-interludes.mts`
   turns each animated source into a webm and an mp4 the element can hold a
   frame of, and each into a WebP poster; `editing` decodes to ONE frame, so it
   is the WebP and nothing else.

   ⚠️ NO NEW `<canvas>`, NO SECOND GL CONTEXT. These are detached `<video>` and
   `Image` elements drawn into the screen texture that already exists, the same
   way the recording is.

   Reduced motion needs no branch here: `Phone3D` returns null before it builds
   a renderer (`if (reduced) return null`), so under that setting there is no
   phone, no composite and not one of these bytes is asked for.
   ═══════════════════════════════════════════════════════════════════════════ */

const INTERLUDE_MEDIA_DIR = "/landing/interludes/";

/**
 * One entry per interlude, in the order `WORD_STACK_INTERLUDES` runs them.
 *
 * `focal` is the fraction of the SOURCE height that lands in the middle of the
 * 16:10 box, so a source taller than the box is cropped where its subject is
 * rather than at its centre. `editing`'s was moved after reading a capture:
 * its caption sat half under the bottom edge until 0.6 brought it up whole.
 */
const INTERLUDE_MEDIA = [
  { file: "ideation", animated: true, focal: 0.5 },
  // Owner, 2026-09-05, on a screenshot of this screen showing the flame:
  // "replace this on editing with the old one and use this gif on the auto
  // warmup and posting". So the two swapped back and across: `editing` is his
  // earlier picture again, one frame, so the WebP and nothing else; the flame
  // (30 frames) is now `posting`, cropped mid-frame on the flame itself. The
  // pirate that was here is gone.
  { file: "editing", animated: false, focal: 0.6 },
  { file: "posting", animated: true, focal: 0.5 },
] as const;

/** What the composite draws in the box: an element and where to crop it. */
type InterludeMedia = { el: HTMLVideoElement | HTMLImageElement; focal: number };

/**
 * The three pictures, each created on the first frame its interlude opens and
 * kept afterwards. Not at page load, where they would compete with the
 * recording and the model for the bytes that decide whether the phone appears.
 * Only the open one plays; every other is paused on the frame it stopped at.
 */
class InterludeMediaSet {
  private readonly els = new Map<number, InterludeMedia>();
  private live = -1;

  private make(k: number): InterludeMedia | undefined {
    const m = INTERLUDE_MEDIA[k];
    if (!m) return undefined;
    if (!m.animated) {
      const im = new Image();
      im.src = `${INTERLUDE_MEDIA_DIR}${m.file}.webp`;
      return { el: im, focal: m.focal };
    }
    const v = document.createElement("video");
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    // `metadata`: the bytes are wanted now (the interlude is open) but the
    // element is 60 KB, not the recording, so there is nothing to schedule.
    v.preload = "metadata";
    // VP9 first, the opposite of the recording's pick: both files here are
    // ours and the webm is the smaller one, where the mp4 is the owner's own
    // master and the webm beside it only a proxy.
    v.src = `${INTERLUDE_MEDIA_DIR}${m.file}.${v.canPlayType("video/webm; codecs=vp9") ? "webm" : "mp4"}`;
    v.load();
    return { el: v, focal: m.focal };
  }

  /** `k` is the open interlude, or -1. Called every frame, including outside. */
  at(k: number): InterludeMedia | undefined {
    if (k !== this.live) {
      const was = this.els.get(this.live)?.el;
      if (was instanceof HTMLVideoElement) was.pause();
      this.live = k;
    }
    if (k < 0) return undefined;
    let media = this.els.get(k);
    if (!media) {
      media = this.make(k);
      if (!media) return undefined;
      this.els.set(k, media);
      if (process.env.NODE_ENV !== "production") {
        // Dev only: the proof harness reads `currentTime` off these to show
        // the open one is running and every other is parked.
        (window as unknown as { __interludeMedia?: Map<number, InterludeMedia> }).__interludeMedia = this.els;
      }
    }
    if (media.el instanceof HTMLVideoElement && media.el.paused && media.el.readyState >= 2) {
      void media.el.play().catch(() => {});
    }
    return media;
  }

  dispose() {
    for (const { el } of this.els.values()) {
      if (el instanceof HTMLVideoElement) {
        el.pause();
        el.removeAttribute("src");
        el.load();
      }
    }
    this.els.clear();
    this.live = -1;
  }
}

class InterludeScreen {
  readonly texture: THREE.CanvasTexture;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  /** Inter, resolved from the token next/font writes on <html>. */
  private family = "system-ui, sans-serif";
  private water = "#02093a";
  private ink = "#ffffff";
  private rtl = false;
  /** `--radius-card`, in texture px: the media box's corner. */
  private radius = 26;
  /** Wrapped lines per body string — re-measuring 20 lines a frame is waste. */
  private readonly wrapped = new Map<string, string[]>();

  constructor() {
    this.canvas = document.createElement("canvas");
    this.canvas.width = INTERLUDE.W;
    this.canvas.height = INTERLUDE.H;
    this.ctx = this.canvas.getContext("2d")!;
    const css = getComputedStyle(document.documentElement);
    const fam = css.getPropertyValue("--font-inter").trim();
    // DESIGN.md, "Type": Inter is the one sans, and the token is the only
    // place its real (hashed) family name exists.
    if (fam) this.family = `${fam}, system-ui, sans-serif`;
    this.readTokens();
    // ⚠️ THE FACE HAS TO BE RESIDENT BEFORE THE FIRST DRAW. `ctx.font` does
    // not trigger a font load, so an unloaded Inter silently falls back to the
    // system sans AND measures differently, which would wrap the paragraph at
    // the wrong width. Loading clears the wrap cache so the first frame after
    // it arrives is re-measured.
    for (const f of [this.headingFont, this.bodyFont]) {
      try {
        void document.fonts.load(f).then(() => this.wrapped.clear(), () => {});
      } catch {
        /* a browser without the Font Loading API keeps the fallback */
      }
    }
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = false;
  }

  /**
   * The ground, the ink and the reading direction, from the ROOT element.
   * Re-read when an interlude opens rather than once at construction: the
   * landing's grounds are tokens other sections re-declare, and a language
   * switch flips `dir` long after this canvas was built. Three reads a visit.
   */
  readTokens() {
    const css = getComputedStyle(document.documentElement);
    this.water = css.getPropertyValue("--loud").trim() || this.water;
    this.ink = css.getPropertyValue("--loud-text").trim() || this.ink;
    this.rtl = document.documentElement.dir === "rtl";
    // The card radius is authored in rem; the canvas only knows px.
    const r = css.getPropertyValue("--radius-card").trim();
    const n = Number.parseFloat(r);
    if (Number.isFinite(n)) {
      const root = Number.parseFloat(css.fontSize) || 16;
      this.radius = (/rem$/.test(r) ? n * root : n) * INTERLUDE.CSS_PX;
    }
  }

  private get headingFont() {
    return `800 ${INTERLUDE.HEADING}px ${this.family}`;
  }
  private get bodyFont() {
    return `400 ${INTERLUDE.BODY}px ${this.family}`;
  }

  /** Greedy wrap at the smaller of the measure and the space between margins. */
  private lines(text: string, font: string, max: number): string[] {
    const cached = this.wrapped.get(`${font}|${max}|${text}`);
    if (cached) return cached;
    const ctx = this.ctx;
    ctx.font = font;
    const out: string[] = [];
    let line = "";
    for (const word of text.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > max) {
        out.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    if (line) out.push(line);
    this.wrapped.set(`${font}|${max}|${text}`, out);
    return out;
  }

  /**
   * The picture, object-cover inside a `--radius-card` box, under a hairline
   * so it reads as a card against the water. It rides the paragraph's own
   * `globalAlpha`, so it arrives and leaves with the words.
   */
  private drawMedia(media: InterludeMedia, x: number, y: number, w: number, h: number) {
    const ctx = this.ctx;
    const { el } = media;
    const sw = el instanceof HTMLVideoElement ? el.videoWidth : el.naturalWidth;
    const sh = el instanceof HTMLVideoElement ? el.videoHeight : el.naturalHeight;
    const ready = el instanceof HTMLVideoElement ? el.readyState >= 2 : el.complete;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, this.radius);
    ctx.clip();
    if (ready && sw > 0 && sh > 0) {
      const s = Math.max(w / sw, h / sh);
      const dw = sw * s;
      const dh = sh * s;
      // The focal point of the SOURCE lands in the middle of the box, then
      // slides back inside its own edges so no gap can open.
      const dy = Math.min(y, Math.max(y + h - dh, y + h / 2 - media.focal * dh));
      ctx.drawImage(el, x + (w - dw) / 2, dy, dw, dh);
    }
    ctx.restore();
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, this.radius);
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.lineWidth = INTERLUDE.CSS_PX;
    ctx.stroke();
  }

  /**
   * One frame: the paused footage, the water at `interludeWater(q)`, the
   * picture and the paragraph at `interludeTextOpacity(q)`. `q` is the
   * interlude's own 0..1.
   */
  draw(
    video: HTMLVideoElement | undefined,
    copy: InterludeCopy,
    q: number,
    media?: InterludeMedia,
  ) {
    const { W, H, MARGIN } = INTERLUDE;
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;

    // 1. THE FRAME THE FOOTAGE STOPPED ON. `videoTimeForTrack` is flat across
    //    the window, so the element is parked on it and this is the same
    //    picture the video texture was showing a frame earlier.
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    if (video && video.readyState >= 2 && video.videoWidth > 0) {
      const s = Math.max(W / video.videoWidth, H / video.videoHeight);
      const dw = video.videoWidth * s;
      const dh = video.videoHeight * s;
      ctx.drawImage(video, (W - dw) / 2, (H - dh) / 2, dw, dh);
    }

    // 2. THE WATER, RISING FROM THE FLOOR OF THE SCREEN.
    const cover = interludeWater(q);
    const crest = H * INTERLUDE.CREST;
    // cover 0 parks the crest one band below the glass; cover 1 pushes it off
    // the top, so the whole screen is water.
    const top = (1 - cover) * (H + crest);
    if (cover > 0.0005) {
      const phase = floodEdgePhase(cover);
      // The flood's path is drawn in a 0..120 x 0..1000 box with the water to
      // the RIGHT of the curve; transposed, the curve runs across the width
      // and the water is BELOW it.
      const m = new DOMMatrix([0, crest / 120, W / 1000, 0, 0, top - crest]);
      const body = new Path2D();
      body.addPath(new Path2D(floodEdgePath(phase)), m);
      body.rect(0, top - 1, W, H - top + 2);
      ctx.globalAlpha = INTERLUDE.ALPHA;
      ctx.fillStyle = this.water;
      ctx.fill(body);
      const line = new Path2D();
      line.addPath(new Path2D(floodEdgeLine(phase)), m);
      ctx.strokeStyle = "rgba(255,255,255,0.22)";
      ctx.lineWidth = 3;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke(line);
    }

    // 3. THE PICTURE AND THE PARAGRAPH, ON THE WATER.
    const opacity = interludeTextOpacity(q);
    if (opacity > 0.002) {
      const wide = W - MARGIN * 2;
      ctx.font = this.bodyFont;
      // The measure, capped by the glass: 30ch of the body face, never wider
      // than the space between the margins.
      const measure = Math.min(wide, ctx.measureText("0".repeat(INTERLUDE.MEASURE)).width);
      const head = this.lines(copy.heading, this.headingFont, wide);
      const body = this.lines(copy.body, this.bodyFont, measure);
      const hl = INTERLUDE.HEADING * INTERLUDE.HEADING_LEADING;
      const bl = INTERLUDE.BODY * INTERLUDE.BODY_LEADING;
      // The box, the gap and the type are ONE block, centred together: the
      // paragraph keeps the same optical centre it had before the picture.
      const boxH = media ? Math.round(wide / INTERLUDE.MEDIA_ASPECT) : 0;
      const lead = media ? boxH + INTERLUDE.MEDIA_GAP : 0;
      const block = lead + head.length * hl + INTERLUDE.GAP + body.length * bl;
      const top = (H - block) / 2 + interludeTextRise(q);
      let y = top + lead + hl * 0.78;
      ctx.globalAlpha = opacity;
      if (media) this.drawMedia(media, MARGIN, top, wide, boxH);
      ctx.fillStyle = this.ink;
      // Logical alignment: Urdu reads from the other margin, same inset.
      ctx.direction = this.rtl ? "rtl" : "ltr";
      ctx.textAlign = "start";
      const x = this.rtl ? W - MARGIN : MARGIN;
      ctx.font = this.headingFont;
      for (const l of head) {
        ctx.fillText(l, x, y);
        y += hl;
      }
      y += INTERLUDE.GAP;
      ctx.font = this.bodyFont;
      for (const l of body) {
        ctx.fillText(l, x, y);
        y += bl;
      }
      ctx.globalAlpha = 1;
    }
    this.texture.needsUpdate = true;
  }
}

/** The owner's recording, if it has landed (a scroll-scrubbed VideoTexture). */
async function pickScreen(): Promise<{ texture?: THREE.Texture; video?: HTMLVideoElement }> {
  try {
    const video = document.createElement("video");
    // The recording (h264) when the browser decodes it, else the VP9 proxy
    // (Playwright's Chromium, which is also how the proofs run). ONE `src`,
    // not `<source>` children, and no `crossOrigin` on a same-origin file:
    // measured 2026-09-03, the `<source>` form left the GL upload with
    // "texImage2D: no video" (a black screen) although the element itself
    // reported readyState 4 and the right currentTime.
    //
    // ⚠️ THE PICK COMES BEFORE THE PROBE. It used to `HEAD` the mp4 whatever
    // the browser could play, so a VP9-only browser touched a 5.5 MB file it
    // would never decode; now the probe and the load name the same URL.
    const src = video.canPlayType("video/mp4") ? SCREEN_SRC : SCREEN_WEBM;
    const head = await fetch(src, { method: "HEAD" });
    if (head.ok && /video/.test(head.headers.get("content-type") ?? "")) {
      video.muted = true;
      video.playsInline = true;
      // `auto`, and NO `<link rel=preload as=video>` beside it. The link
      // named the mp4 unconditionally while `src` could be the webm, and even
      // when they agreed the two were separate fetches: measured 2026-09-04,
      // the recording arrived TWICE in one run of three. The element's own
      // `preload="auto"` already asks for the bytes as early, and the phone
      // only mounts when it is near, so "as early" is now late enough.
      video.preload = "auto";
      video.src = src;
      video.load();
      if (process.env.NODE_ENV !== "production") {
        (window as unknown as { __phone3dVideo?: HTMLVideoElement }).__phone3dVideo = video;
      }
      const tex = new THREE.VideoTexture(video);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      return { texture: tex, video };
    }
  } catch {
    /* no recording yet */
  }
  return {};
}

/**
 * Load the model, normalise it to 1 unit tall facing +Z, and work out where
 * the screen is: the largest glass mesh across the front is the display's
 * cover (`Glass_-_Heavy_Color` on the Air); our screen plane sits a hair in
 * front of it, inset for the bezel. The model's own materials are kept — the
 * Air ships in its blue.
 */
async function loadModel(env: THREE.Texture | null): Promise<{ group: THREE.Group; screen: ScreenSpec; front: THREE.Mesh | null } | null> {
  try {
    const head = await fetch(GLB_SRC, { method: "HEAD" });
    if (!head.ok) return null;
    const draco = new DRACOLoader();
    draco.setDecoderPath("/landing/devices/draco/");
    const loader = new GLTFLoader();
    loader.setDRACOLoader(draco);
    if (process.env.NODE_ENV !== "production") {
      loader.manager.onError = (url) => console.warn("[phone3d] load error", url.slice(-48));
    }
    const gltf = await loader.loadAsync(GLB_SRC);
    draco.dispose();
    const root = gltf.scene;

    // Orient: height = longest axis → Y; the camera side is the thick side,
    // so the front (the thin, flat side) faces +Z.
    const size0 = new THREE.Vector3();
    const box0 = new THREE.Box3().setFromObject(root);
    box0.getSize(size0);
    const axes = [size0.x, size0.y, size0.z];
    const longest = axes.indexOf(Math.max(...axes));
    const shortest = axes.indexOf(Math.min(...axes));
    const wrap = new THREE.Group();
    wrap.add(root);
    if (longest === 0) wrap.rotation.z = Math.PI / 2;
    else if (longest === 2) wrap.rotation.x = -Math.PI / 2;
    if (longest !== 0 && shortest === 0) wrap.rotation.y = Math.PI / 2;
    wrap.updateMatrixWorld(true);

    // The front glass: the largest mesh whose material is glass.
    let front: THREE.Mesh | null = null;
    let frontArea = 0;
    const wsize = new THREE.Vector3();
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      const name = `${m.name} ${mats.map((x) => x.name).join(" ")}`.toLowerCase();
      if (!/glass|screen|display/.test(name)) return;
      new THREE.Box3().setFromObject(m).getSize(wsize);
      const dims = [wsize.x, wsize.y, wsize.z].sort((a, b) => b - a);
      const area = dims[0] * dims[1];
      if (area > frontArea) {
        front = m;
        frontArea = area;
      }
    });

    // Materials: the model's own blue stays, but its glass renders as a white
    // sheet under a studio environment, so the front cover becomes black
    // glass (our screen and bezel sit over the display area; what is left of
    // it is the bezel ring) and every other material takes a softer
    // reflection so the anodised blue reads as blue, not as white.
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      m.material = mats.map((x) => {
        const std = x as THREE.MeshStandardMaterial;
        const keepName = (mat: THREE.Material) => {
          mat.name = x.name; // the carve below finds parts by material name
          return mat;
        };
        // The front glass becomes THE SCREEN (see `screenMaterial`): our
        // texture is mapped onto the model's own face, nothing stands proud
        // of it. Owner: *"our screen quad is a separate slab floating in
        // front of the model's face"* — it was; it is not any more.
        if (m === front) return std;
        if ("envMapIntensity" in std) std.envMapIntensity = 0.45;
        // ═══ THE BACK PANEL, AND WHY THE APPLE LOGO WAS A GHOST ═══════════
        // Owner, 2026-09-04, with a photo of the back: *"for the iphone I can
        // barely see the logo, are you able to adjust lighitng on there and
        // make it less bright or move the lighiting angle"*.
        //
        // The logo is in the GLB already, and no decal is allowed (owner:
        // *"what is this weird fake apple logo on top of the real one"*). The
        // back's metallicRoughness map (tex2.png) paints the apple's shape
        // with GREEN 0 on a green-1 field: roughness 0 inside the mark, 1
        // outside. That IS the real thing: a polished mirror inset in a matte
        // back, which reads by REFLECTION CONTRAST, not by colour (the albedo
        // map differs by about 3%).
        //
        // ⚠️ But the material shipped with `metallicFactor: 0`, and the map's
        // BLUE channel (metalness) is 1 everywhere, so the factor multiplied
        // the whole panel to a dielectric. A roughness-0 dielectric returns
        // about 4% at normal incidence, which is nothing. Measured before this:
        // logo-to-back luminance contrast 1.028:1, and the panel's own
        // standard deviation 0.004 over a 300x560 box, i.e. one flat field.
        // Restoring metalness is what makes the mirror a mirror; the roughness
        // factor keeps the field around it satin rather than dead matte, so
        // the mark reflects a different part of the room than its surround.
        //
        // ⚠️ AND `envMapIntensity` IS INERT WITHOUT `envMap`. three 0.185
        // only writes that uniform when the material carries its OWN env map
        // (WebGLMaterials.refreshUniformsStandard: `if (material.envMap)`);
        // a material lit by `scene.environment` alone reads
        // `scene.environmentIntensity`, which is 1. Measured: dropping this
        // material's `envMapIntensity` from 0.9 to 0 moved the back by 0.004,
        // and turning BOTH directional lights off moved it by nothing. The
        // room was doing all the work at full strength. Handing the material
        // the scene's own PMREM texture is what puts the number back in
        // charge, and 0.26 of the room is what takes the back from blown-out
        // (mean 0.85, sd 0.004, one flat field) to a lit body (mean 0.64,
        // sd 0.15) with the logo at 0.06 against 0.72.
        if (/plastic/i.test(x.name)) {
          std.metalness = 1;
          std.roughness = 0.5;
          std.envMap = env;
          std.envMapIntensity = 0.26;
          return std;
        }
        if (/glass/i.test(x.name)) {
          // The camera glass. Owner: *"there's this weird white circle"* —
          // a dark, mirror-smooth lens under a white studio environment
          // reflects the room and reads as a flat white disc, so the lens
          // and its surround take a low reflection and a little roughness:
          // near-black sapphire with a soft bevel highlight. The frosted
          // window (the flash) stays a small warm-white lens.
          if (/frosted/i.test(x.name)) {
            return keepName(new THREE.MeshPhysicalMaterial({
              color: 0xf4eedc,
              metalness: 0,
              roughness: 0.45,
              clearcoat: 0.6,
              clearcoatRoughness: 0.3,
              envMapIntensity: 0.3,
            }));
          }
          // Measured by hiding meshes one at a time: `Glass_-_Medium_Color`
          // is the dome over the lens, and with a clearcoat it reflected the
          // whole studio as a grey coin. Black glass, almost no reflection.
          return keepName(new THREE.MeshPhysicalMaterial({
            color: 0x04060a,
            metalness: 0.2,
            roughness: 0.35,
            clearcoat: 0.15,
            clearcoatRoughness: 0.5,
            envMapIntensity: 0.08,
          }));
        }
        return std;
      });
      if (m.material.length === 1) m.material = m.material[0];
    });

    // ═══ THE LENS DOME IS PART OF THE BODY MESH ════════════════════════════
    // Owner: *"there's this weird white circle"*. The model merges the lens's
    // outer dome into the anodised-aluminium body mesh, so it took the rails'
    // bright metal and reflected the studio as a flat white disc. The dome
    // is carved out by position — the triangles within the lens's footprint
    // on the camera side, measured from the lens glass mesh's own bounds —
    // into a second material group: near-black sapphire with a soft bevel.
    {
      let lensGlass: THREE.Mesh | null = null;
      let body: THREE.Mesh | null = null;
      root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const name = (Array.isArray(m.material) ? m.material[0] : m.material).name.toLowerCase();
        if (/glass_blue/.test(name)) lensGlass = m;
        if (/aluminum|aluminium/.test(name)) body = m;
      });
      if (lensGlass && body) {
        const lb = new THREE.Box3().setFromObject(lensGlass);
        const lc = new THREE.Vector3();
        lb.getCenter(lc);
        const lsz = new THREE.Vector3();
        lb.getSize(lsz);
        const bodyMesh = body as THREE.Mesh;
        const geo = bodyMesh.geometry.index ? bodyMesh.geometry.toNonIndexed() : bodyMesh.geometry;
        bodyMesh.geometry = geo;
        const pos = geo.attributes.position;
        const world = new THREE.Vector3();
        bodyMesh.updateWorldMatrix(true, false);
        const inv = bodyMesh.matrixWorld;
        // The lens axis runs along the phone's thin axis; the footprint is a
        // disc in the other two, ~3.6× the lens glass's own radius.
        const r = Math.max(lsz.x, lsz.z) * 1.8;
        const order: number[] = [];
        const tris = pos.count / 3;
        const inLens = new Uint8Array(tris);
        for (let t = 0; t < tris; t++) {
          let cx = 0, cy = 0, cz = 0;
          for (let k = 0; k < 3; k++) {
            world.fromBufferAttribute(pos, t * 3 + k).applyMatrix4(inv);
            cx += world.x / 3; cy += world.y / 3; cz += world.z / 3;
          }
          const d = new THREE.Vector3(cx, cy, cz).sub(lc);
          // Distance from the lens axis (drop the thin axis, the one the
          // lens glass is thinnest along).
          const thin = lsz.x < lsz.y && lsz.x < lsz.z ? "x" : lsz.y < lsz.z ? "y" : "z";
          const dist = thin === "x" ? Math.hypot(d.y, d.z) : thin === "y" ? Math.hypot(d.x, d.z) : Math.hypot(d.x, d.y);
          const along = thin === "x" ? d.x : thin === "y" ? d.y : d.z;
          inLens[t] = dist < r && Math.abs(along) < lsz.x + lsz.y + lsz.z ? 1 : 0;
        }
        for (let t = 0; t < tris; t++) if (!inLens[t]) order.push(t);
        const split = order.length;
        for (let t = 0; t < tris; t++) if (inLens[t]) order.push(t);
        // Reorder the triangles so each group is contiguous.
        const re = (attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => {
          const a = attr as THREE.BufferAttribute;
          const out = new Float32Array(a.count * a.itemSize);
          for (let i = 0; i < tris; i++) {
            const src = order[i] * 3;
            for (let k = 0; k < 3; k++) for (let c = 0; c < a.itemSize; c++) {
              out[(i * 3 + k) * a.itemSize + c] = a.array[(src + k) * a.itemSize + c] as number;
            }
          }
          return new THREE.BufferAttribute(out, a.itemSize);
        };
        for (const key of Object.keys(geo.attributes)) geo.setAttribute(key, re(geo.attributes[key]));
        geo.clearGroups();
        geo.addGroup(0, split * 3, 0);
        geo.addGroup(split * 3, (tris - split) * 3, 1);
        const base = Array.isArray(bodyMesh.material) ? bodyMesh.material[0] : bodyMesh.material;
        bodyMesh.material = [
          base,
          new THREE.MeshPhysicalMaterial({
            color: 0x06090f,
            metalness: 0.6,
            roughness: 0.2,
            clearcoat: 0.8,
            clearcoatRoughness: 0.25,
            envMapIntensity: 0.22,
          }),
        ];
      }
    }

    // Face the screen at the camera: if the front glass sits behind the
    // model's middle it is facing −Z, so turn the model a half-turn about Y.
    if (front) {
      const mid = new THREE.Vector3();
      new THREE.Box3().setFromObject(wrap).getCenter(mid);
      const fc = new THREE.Vector3();
      new THREE.Box3().setFromObject(front as THREE.Mesh).getCenter(fc);
      if (fc.z < mid.z) {
        wrap.rotation.y += Math.PI;
        wrap.updateMatrixWorld(true);
      }
    }
    const box = new THREE.Box3().setFromObject(wrap);
    const size = new THREE.Vector3();
    const centre = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(centre);
    const g = new THREE.Group();
    g.add(wrap);
    wrap.position.sub(centre);
    g.scale.setScalar(1 / size.y);
    wrap.updateMatrixWorld(true);

    // The screen, in the normalised frame: the front glass's box (or the
    // model's) inset by a bezel; its front z plus a hair.
    const fb = front ? new THREE.Box3().setFromObject(front as THREE.Mesh) : box;
    const fsize = new THREE.Vector3();
    fb.getSize(fsize);
    const k = 1 / size.y;
    const inset = fsize.x * 0.035;
    const screen: ScreenSpec = {
      w: (fsize.x - inset * 2) * k,
      h: (fsize.y - inset * 2) * k,
      r: (fsize.x - inset * 2) * k * 0.14,
      z: (fb.max.z - centre.z) * k + 0.0012,
    };
    return { group: g, screen, front: front as THREE.Mesh | null };
  } catch (err) {
    if (process.env.NODE_ENV !== "production") console.warn("[phone3d] GLB not used:", err);
    return null;
  }
}

/** One frame of the timeline: where the phone is and what it shows. */
type Pose = {
  visible: boolean;
  /** Centre, viewport px. */
  x: number;
  y: number;
  /** Height, viewport px. */
  h: number;
  /** Degrees. */
  rx: number;
  ry: number;
  rz: number;
  /** Seconds into the screen video (when `screen` is "video"). */
  t: number;
  /** What the glass shows: the owner's recording, or the drawn reels. */
  screen: "video" | "reels";
  /**
   * Which interlude the glass is inside, or -1. When it is >= 0 the screen is
   * the composite (`InterludeScreen`): the paused frame with the dark water
   * over it. Optional so every other phase keeps its literal unchanged.
   */
  interlude?: number;
  /** That interlude's own 0..1 — the water's rise, the paragraph, the drain. */
  interludeQ?: number;
  /** The pointer can spin it. */
  interactive: boolean;
  /** The sticker's white die-cut edge, 1 = full, 0 = none. */
  outline?: number;
};

type Layout = {
  nav: number;
  /** Where the sticky frames actually pin: the stage's own CSS `top`, falling
   *  back to the nav height. Read ONCE per layout instead of twice per frame —
   *  `getComputedStyle` forces a style recalc and the frame did two of them. */
  pinTop: number;
  /** The statement section's top — the earliest the phone may exist. */
  stTop: number;
  wsTop: number;
  wsH: number;
  rbTop: number;
  rbH: number;
  scenePhone: HTMLElement | null;
  /** The word stack's sticky stage — the scene phone's pinned frame. */
  stage: HTMLElement | null;
  sticker: HTMLElement | null;
  ribbonFront: HTMLElement | null;
};

function readLayout(): Layout | null {
  const ws = document.getElementById("word-stack");
  const front = document.querySelector<HTMLElement>("[data-ribbon-front]");
  // The near-half canvas is portalled to <body>, so the section is found by
  // its own marker, not by walking up from the canvas.
  const rb = document.querySelector<HTMLElement>("[data-brand-ribbon]");
  if (!ws || !rb) return null;
  const nav =
    Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue("--nav-height"),
    ) || 56;
  const wsR = ws.getBoundingClientRect();
  const rbR = rb.getBoundingClientRect();
  const st = document.querySelector<HTMLElement>("[data-statement-progress]");
  const stTop = st ? st.getBoundingClientRect().top + window.scrollY : wsR.top + window.scrollY;
  const phones = ws.querySelectorAll<HTMLElement>("[data-scene-phone]");
  const stage = ws.querySelector<HTMLElement>("[data-word-stack-stage]");
  return {
    nav,
    pinTop: stage
      ? Number.parseFloat(getComputedStyle(stage).top) || 0
      : nav,
    stTop,
    wsTop: wsR.top + window.scrollY,
    wsH: wsR.height,
    rbTop: rbR.top + window.scrollY,
    rbH: rbR.height,
    // The last scene's phone is the one that lifts off; every scene phone
    // shares the same well, so any of them gives the rect.
    scenePhone: (phones[phones.length - 1]?.firstElementChild as HTMLElement) ?? null,
    stage,
    sticker: document.querySelector<HTMLElement>("[data-phone-sticker]"),
    ribbonFront: front,
  };
}

function rectOf(el: HTMLElement): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
}

/**
 * The pose at this scroll position. `spin` is the visitor's own turn, `hover`
 * the levitation clock, both only honoured in the ribbon.
 */
function poseAt(
  L: Layout,
  scrollY: number,
  W: number,
  H: number,
  spin: number,
  tilt: number,
  hover: { y: number; rz: number },
): Pose {
  const hidden: Pose = { visible: false, x: 0, y: 0, h: 1, rx: 0, ry: 0, rz: 0, t: 0, screen: "video", interactive: false };
  // ⛔ THE HARD WINDOW. Past the ribbon's track the phone does not exist,
  // whatever the phases below would compute: never over the checkerboard,
  // the cards or the pricing. Its start is the sticker slot coming on screen
  // (phase 1), never the hero.
  if (scrollY >= L.rbTop + L.rbH - H) return hidden;
  const restH = H * (W <= COMPACT_MAX_WIDTH ? RIBBON_HEIGHT.compact : RIBBON_HEIGHT.wide);
  // Where the sticky frames actually pin: their own CSS `top`, read from the
  // word stack's stage (the ribbon's frame uses the same token). `L.nav` is
  // the nav's height and was one nav short of the truth here — measured: the
  // parked pose read 505 at "pin+1" and 450 sixty pixels later.
  const pinTop = L.pinTop;
  const centre = { x: W / 2, y: pinTop + (H - pinTop) / 2 };

  // 4. The ribbon, from the pixel its frame pins on.
  const rbPin = L.rbTop - pinTop;
  if (scrollY >= rbPin) {
    const q = clamp01((scrollY - L.rbTop) / (L.rbH - H));
    if (q >= 0.999) return hidden;
    const e = clamp01((q - RIBBON_EXIT_START) / (1 - RIBBON_EXIT_START));
    const exit = e * e * e;
    const reelT = lerp(SCREEN_CUES.reels, SCREEN_CUES.end, clamp01(q / RIBBON_EXIT_START));
    return {
      visible: true,
      x: centre.x,
      y: centre.y + hover.y + exit * H * 1.5,
      h: restH,
      rx: tilt,
      ry: REST.y + spin + exit * 720,
      rz: REST.z + hover.rz,
      t: reelT,
      screen: "reels",
      interactive: e === 0,
    };
  }

  // 3. The exit flight, and the hold at centre after it.
  const wsP = (scrollY - L.wsTop) / (L.wsH - H);
  const flood = floodProgress(clamp01(wsP));
  const [f0, f1] = WORD_STACK_FLOOD.flight;
  if (flood >= f0 && L.scenePhone) {
    const s = rectOf(L.scenePhone);
    const t = easeInOut(clamp01((flood - f0) / (f1 - f0)));
    return {
      visible: true,
      x: lerp(s.x, centre.x, t),
      y: lerp(s.y, centre.y, t) - Math.sin(Math.PI * t) * s.h * 0.12,
      h: lerp(s.h, restH, t),
      rx: 360 * t,
      ry: (360 + REST.y) * t,
      rz: REST.z * t,
      t: WORD_STACK_VIDEO.posting[1],
      screen: "video",
      interactive: false,
    };
  }

  // 2. Parked on the word stack's left panel for the whole section, the
  //    recording scrubbed by the words' own progress, and the visitor's hand
  //    on it. Owner: *"allow me to kinda play with the phone, like drag it
  //    around, like spin it horizontally. For vertically just allow me to
  //    tilt it."* The drag nests inside the scroll pose: `spin` about Y,
  //    `tilt` about X, both springing home when let go.
  if (scrollY >= L.wsTop - pinTop && L.scenePhone) {
    const s = rectOf(L.scenePhone);
    const track = clamp01(wsP);
    const k = activeInterlude(track);
    const q = k < 0 ? 0 : interludeProgress(track, k);
    // See `INTERLUDE_PHONE_HEIGHT`: only below `md`, only while the water is
    // up, and 0 at both edges of every window.
    const forward = k >= 0 && W <= COMPACT_MAX_WIDTH ? interludeWater(q) : 0;
    return {
      visible: true,
      x: lerp(s.x, centre.x, forward),
      y: lerp(s.y, centre.y, forward),
      h: lerp(s.h, H * INTERLUDE_PHONE_HEIGHT, forward),
      rx: tilt,
      ry: spin,
      rz: 0,
      // Flat across every interlude window: the footage holds its frame
      // while the dark water is up (see `contentProgress`).
      t: videoTimeForTrack(track),
      screen: "video",
      // The water fills THE PHONE. Owner: *"this should be on the phone not a
      // separate overlay"* — so the interlude is a state of the screen
      // texture, and the pose carries which one and how far into it.
      interlude: k,
      interludeQ: q,
      // The drag-spin is the visitor's outside the interludes; under the
      // water the phone is covered and the pointer is not for it.
      interactive: k < 0,
    };
  }

  // 1. From the statement's sticker to the first scene phone. The statement
  //    writes its exit (0..1) on its own section; the sticker hides itself
  //    past exit 0.02 but keeps its box. This phone appears there, spins a
  //    turn, and lands on scene 0's PINNED rect — computed from the scene
  //    phone's offset inside its stage plus the stage's pinned top, because
  //    the stage is still sliding up while this runs — then holds until the
  //    stage pins and the DOM phone takes over.
  if (L.sticker && L.scenePhone && L.stage) {
    // The statement's own exit is a SPRUNG value written to the DOM; driving
    // the flight from it lagged the scroll, so the stack could pin (a pure
    // scroll event) while the phone was still on its way — owner: *"the phone
    // goes to the bottom of the screen before centering itself"*. The flight
    // is a pure function of scrollY: the statement's exit formula inverted
    // (progress 0.3 is settle, 1 is its end), ending on the pixel the stack
    // pins.
    const stSection = L.sticker.closest<HTMLElement>("[data-statement-progress]");
    const stRect = stSection?.getBoundingClientRect();
    const stTop = stRect ? stRect.top + scrollY : L.stTop;
    const stH = stRect ? stRect.height : 0;
    const exit = stH > H ? ((scrollY - stTop) / (stH - H) - 0.3) / 0.7 : 0;
    const a = rectOf(L.sticker);
    // Drawn in the slot from the moment the slot is on screen — the photo
    // sticker hides itself while this canvas is live, so an empty slot is the
    // one thing that must never happen. Owner: *"Why isn't the phone sticker
    // there?"*
    if (a.y + a.h / 2 < 0 || a.y - a.h / 2 > H) return hidden;
    if (!Number.isFinite(exit)) return hidden;
    const ph = L.scenePhone.getBoundingClientRect();
    const st = L.stage.getBoundingClientRect();
    // The stage's pinned top is its own sticky `top`, read from CSS — not
    // the nav constant, which put the landing 56px low and let the phone
    // "correct" upward on the pin (owner: *"the phone goes to the bottom of
    // the screen before centering itself vertically"*).
    const b = {
      x: ph.left - st.left + ph.width / 2,
      y: pinTop + (ph.top - st.top) + ph.height / 2,
      h: ph.height,
    };
    const angle = Number.parseFloat(L.sticker.dataset.rotate ?? "0") || STICKER_TILT_DEG;
    // Still at the sticker's pose through its fade, then the turn and travel.
    const t = easeInOut(clamp01((exit - STICKER_HANDOFF[0]) / (STICKER_HANDOFF[1] - STICKER_HANDOFF[0])));
    return {
      visible: true,
      x: lerp(a.x, b.x, t),
      y: lerp(a.y, b.y, t),
      h: lerp(a.h, b.h, t),
      rx: 0,
      // Back to the camera at the sticker (180°), a half-turn to the front.
      ry: 180 + 180 * t,
      rz: lerp(angle, 0, t),
      t: WORD_STACK_VIDEO.inspo[0],
      screen: "video",
      interactive: false,
      outline: 1 - clamp01(t / 0.1),
    };
  }
  return hidden;
}

/**
 * Pointer drag → a turn about Y (free, with a throw) and a tilt about X
 * (clamped to ±18°), both springing home ~2s after release. Keyboard arrows
 * do the same. `touch-action: pan-y` on the hit box leaves the page's own
 * vertical scroll alone.
 */
const TILT_MAX = 18;
function useDragSpin(hit: React.RefObject<HTMLDivElement | null>) {
  const spin = useRef(0);
  const tilt = useRef(0);
  const vel = useRef(0);
  const dragging = useRef(false);
  const idleSince = useRef(0);
  const last = useRef({ x: 0, y: 0, t: 0 });

  useEffect(() => {
    const el = hit.current;
    if (!el) return;
    const down = (e: PointerEvent) => {
      dragging.current = true;
      vel.current = 0;
      last.current = { x: e.clientX, y: e.clientY, t: e.timeStamp };
      el.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!dragging.current) return;
      const dx = e.clientX - last.current.x;
      const dy = e.clientY - last.current.y;
      const dt = Math.max(1, e.timeStamp - last.current.t);
      const dDeg = dx * 0.45;
      spin.current += dDeg;
      vel.current = dDeg / dt;
      tilt.current = Math.max(-TILT_MAX, Math.min(TILT_MAX, tilt.current - dy * 0.25));
      last.current = { x: e.clientX, y: e.clientY, t: e.timeStamp };
    };
    const up = (e: PointerEvent) => {
      if (!dragging.current) return;
      dragging.current = false;
      idleSince.current = performance.now();
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    };
    const key = (e: KeyboardEvent) => {
      const dx = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
      const dy = e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0;
      if (!dx && !dy) return;
      e.preventDefault();
      spin.current += dx * 18;
      tilt.current = Math.max(-TILT_MAX, Math.min(TILT_MAX, tilt.current + dy * 6));
      idleSince.current = performance.now();
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("keydown", key);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("keydown", key);
    };
  }, [hit]);

  /** Advance the physics by `dt` ms; returns the current turn and tilt. */
  const step = (dt: number, now: number) => {
    if (!dragging.current) {
      if (Math.abs(vel.current) > 0.0005) {
        // The throw: velocity decays over ~1s.
        spin.current += vel.current * dt;
        vel.current *= Math.pow(0.05, dt / 1000);
      } else if (now - idleSince.current > 2000) {
        // Ease home once left alone.
        const k = Math.pow(0.02, dt / 1000);
        if (Math.abs(spin.current) > 0.05) spin.current *= k;
        if (Math.abs(tilt.current) > 0.05) tilt.current *= k;
      }
    }
    return { spin: spin.current, tilt: tilt.current };
  };
  return step;
}

export default function Phone3D() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const hitRef = useRef<HTMLDivElement | null>(null);
  const reduced = useReducedMotion() ?? false;
  const stepSpin = useDragSpin(hitRef);

  /**
   * The three interlude paragraphs, translated, in a ref rather than in the
   * effect's dependencies: the effect below builds a WebGL context, a scene
   * and a model, and rebuilding all of that because a visitor changed language
   * would be a black frame for no reason. The composite reads the ref on the
   * frame it draws, so a language change lands on the next frame.
   */
  const t = useEditorT("landing");
  const copy = useRef<InterludeCopy[]>([]);
  // Declared BEFORE the scene's effect so it has run by the first frame.
  useEffect(() => {
    copy.current = WORD_STACK_INTERLUDES.map(({ key }) => ({
      heading: t(`wordStack.interlude.${key}.heading`),
      body: t(`wordStack.interlude.${key}.body`),
    }));
  }, [t]);

  useEffect(() => {
    if (reduced) return;
    const host = hostRef.current;
    const hit = hitRef.current;
    if (!host || !hit) return;
    // ⚠️ ONE RENDERER. Owner: *"why is there a duplicate?"* — a double-invoked
    // effect (StrictMode, a hot reload mid-cleanup) must never leave two
    // canvases drawing two phones. If this host already carries one, reuse
    // nothing and bail; the previous effect's cleanup removes it.
    if (host.querySelector("canvas")) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: true,
        powerPreference: "high-performance",
        // Dev only: lets the proof harness read the drawn phone's box back.
        preserveDrawingBuffer: process.env.NODE_ENV !== "production",
      });
    } catch {
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.9;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(renderer.domElement);
    const onLost = (e: Event) => {
      e.preventDefault();
      // Without a GPU the sticker photo is the phone again.
      delete document.documentElement.dataset.phone3d;
    };
    renderer.domElement.addEventListener("webglcontextlost", onLost);

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    // Held, not just assigned: the back panel takes this same texture as its
    // OWN `envMap` so that its `envMapIntensity` is read at all (see the
    // material pass in `loadModel`).
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    // Owner: *"There should be more dramatic lighting on the 3D model."* A
    // strong key from the top-left with a visible falloff across the back, a
    // cool rim on the right edge, and little ambient so the shadows are deep.
    //
    // ⬅️ THE KEY CAME ROUND TOWARD THE CAMERA, 2026-09-04. Owner, on the
    // back: *"are you able to adjust lighitng on there and make it less
    // bright or move the lighiting angle"*. It sat at (-1.2, 1.4, 1.0), 61.5°
    // off the camera axis, which raked the back's top edge and left the mark
    // in an even field. At (-1.0, 1.15, 1.5) it is 45.5° off the axis: still
    // upper-left, still a falloff across the body, but the satin back now
    // catches a broad lobe where the mirror logo does not. THE INTENSITY IS
    // UNCHANGED. Measured on a front-facing capture, moving it costs the
    // screen 0.54% of its pixel mean (0.37892 → 0.38097).
    const key = new THREE.DirectionalLight(0xfff1e0, 2.0);
    key.position.set(-1.0, 1.15, 1.5);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xbcd4ff, 2.0);
    rim.position.set(1.4, 0.3, -0.6);
    scene.add(rim);
    const fill = new THREE.HemisphereLight(0xffffff, 0x0b1a33, 0.22);
    scene.add(fill);

    const camera = new THREE.PerspectiveCamera(30, 1, 1, PERSPECTIVE_PX * 4);
    camera.position.z = PERSPECTIVE_PX;

    const phone = new THREE.Group();
    // ZXY: rotateZ · rotateX · rotateY, the same composition the DOM phone had.
    phone.rotation.order = "ZXY";
    let body: THREE.Object3D = buildBody();
    phone.add(body);
    let screenGroup: THREE.Group | null = null;
    let screenMat: THREE.MeshBasicMaterial | null = null;
    let video: HTMLVideoElement | undefined;
    let videoTex: THREE.Texture | undefined;
    const reels = new ReelScreen();
    const reelsTex = reels.texture;
    // The interlude composite: the paused frame, the water, the paragraph.
    const interludeScreen = new InterludeScreen();
    // The three feature pictures, each loaded the first time its interlude opens.
    const interludeMedia = new InterludeMediaSet();
    let disposed = false;
    let frontMesh: THREE.Mesh | null = null;
    let currentTex: THREE.Texture | null = null;
    let outline: THREE.Group | null = null;
    let modelReady = false;
    /**
     * Fit the texture to the model's front glass WITHOUT stretching. The
     * glass's UVs are a clean 0..1 rect over a 7.234 × 15.386 face (aspect
     * 0.470); the recording is 720 × 1566 (0.460) and the reels canvas 540 ×
     * 1170 (0.462), so the glass is a hair wider — the texture is cropped
     * top and bottom to keep its own aspect (`repeat`/`offset`), never scaled
     * unevenly. Then the half turn: the glass's UVs run inverted relative to
     * the texture (measured with a test pattern: the "R" and the up-arrow read
     * right after a 180° turn about the centre; no mirror).
     */
    /**
     * ═══ THE FACE'S UV RECT, READ FROM THE MESH ═══════════════════════════
     * The front glass's UVs do not span 0..1 and run reversed on both axes
     * (a ruler texture read: columns from the left edge to the right ran 4→0,
     * rows from the bottom up ran A→I). Guessing the span by eye produced,
     * in turn, a 10% cut on the left, then both edges cropped — owner: *"the
     * left ~12% of the recording is off the glass"*, *"Now it's being
     * stretched horizontally too far"*. So the rect is now measured from the
     * geometry itself once the model is in: the UV bounding box of the
     * triangles whose normals face the camera (+Z), which is exactly the
     * visible face. `faceUV` is {u0,u1,v0,v1}; the matrix maps it to the
     * picture with the rule per texture: the RECORDING fits its full width
     * inside the glass and is centred vertically (letterbox); the REEL
     * STILLS cover.
     */
    let faceUV = { u0: 0, u1: 0.5, v0: 0, v1: 0.87 };
    const fit = (tex: THREE.Texture, texAspect: number, glassAspect: number, mode: "contain-width" | "cover") => {
      const du = faceUV.u1 - faceUV.u0;
      const dv = faceUV.v1 - faceUV.v0;
      // Picture box inside the glass, in glass-fraction units (0..1 each).
      let sx = 1;
      let sy = 1;
      if (mode === "cover") {
        if (glassAspect > texAspect) sy = texAspect / glassAspect;
        else sx = glassAspect / texAspect;
      } else {
        // Full width always; if the glass is taller than the picture the
        // rest is bands, if shorter the picture's top/bottom are trimmed.
        sy = texAspect / glassAspect;
      }
      const ox = (1 - sx) / 2;
      const oy = (1 - sy) / 2;
      tex.matrixAutoUpdate = false;
      // face u ∈ [u0,u1] → glass x ∈ [1,0] (reversed) → picture t_u = ox + sx·x
      // face v ∈ [v0,v1] → glass y ∈ [1,0] (reversed) → picture t_v = oy + sy·y
      tex.matrix.set(
        -sx / du, 0, ox + sx * (1 + faceUV.u0 / du),
        0, -sy / dv, oy + sy * (1 + faceUV.v0 / dv),
        0, 0, 1,
      );
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.needsUpdate = true;
    };
    const measureFaceUV = (mesh: THREE.Mesh) => {
      const geo = mesh.geometry;
      const pos = geo.attributes.position;
      const nrm = geo.attributes.normal;
      const uv = geo.attributes.uv;
      if (!pos || !nrm || !uv) return;
      mesh.updateWorldMatrix(true, false);
      const nm = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
      const n = new THREE.Vector3();
      const w = new THREE.Vector3();
      // The glass has more than one front-facing layer (the outer cover and
      // an inner display quad share the +Z direction but not the UV rect);
      // only the OUTERMOST layer is seen, so its verts are the ones within a
      // hair of the frontmost z.
      let zMax = -1e9;
      let zMin = 1e9;
      for (let i = 0; i < pos.count; i++) {
        w.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        if (w.z > zMax) zMax = w.z;
        if (w.z < zMin) zMin = w.z;
      }
      const zCut = zMax - (zMax - zMin) * 0.05;
      let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9, count = 0;
      for (let i = 0; i < pos.count; i++) {
        n.fromBufferAttribute(nrm, i).applyMatrix3(nm).normalize();
        if (n.z < 0.9) continue;
        w.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        if (w.z < zCut) continue;
        const u = uv.getX(i);
        const v = uv.getY(i);
        if (u < u0) u0 = u;
        if (u > u1) u1 = u;
        if (v < v0) v0 = v;
        if (v > v1) v1 = v;
        count++;
      }
      if (count > 3 && u1 - u0 > 0.05 && v1 - v0 > 0.05) faceUV = { u0, u1, v0, v1 };
      if (process.env.NODE_ENV !== "production") {
        (window as unknown as { __phone3dFaceUV?: typeof faceUV }).__phone3dFaceUV = faceUV;
      }
    };
    let glassAspect = ASPECT;
    const texAspectOf = (tex: THREE.Texture) => {
      const im = tex.image as { videoWidth?: number; videoHeight?: number; width?: number; height?: number } | undefined;
      const w = im?.videoWidth || im?.width || 0;
      const h = im?.videoHeight || im?.height || 0;
      return w && h ? w / h : 720 / 1566;
    };
    // The recording AND the interlude composite are 720x1566 and fill the
    // glass's width; only the drawn reels' canvas covers.
    const orient = (tex: THREE.Texture) =>
      fit(tex, texAspectOf(tex), glassAspect, tex === reelsTex ? "cover" : "contain-width");
    const applyScreen = (tex: THREE.Texture) => {
      if (frontMesh) {
        orient(tex);
        const mat = frontMesh.material as THREE.MeshPhysicalMaterial;
        mat.emissiveMap = tex;
        mat.needsUpdate = true;
      } else if (screenMat) {
        screenMat.map = tex;
        screenMat.needsUpdate = true;
      }
    };
    const mountScreen = (spec: ScreenSpec) => {
      if (screenGroup) phone.remove(screenGroup);
      screenGroup = buildScreen(videoTex ?? reelsTex, spec);
      screenMat = (screenGroup.children[1] as THREE.Mesh).material as THREE.MeshBasicMaterial;
      phone.add(screenGroup);
    };
    mountScreen(SLAB_SCREEN);
    void pickScreen().then((s) => {
      if (disposed) return;
      video = s.video;
      videoTex = s.video ? s.texture : undefined;
      return loadModel(envTex).then((glb) => {
        if (disposed) return;
        if (glb) {
          phone.remove(body);
          body = glb.group;
          phone.add(body);
          const bb = new THREE.Box3().setFromObject(glb.group);
          outline = stickerOutline(glb.group);
          phone.add(outline);
          if (glb.front) {
            const fbox = new THREE.Box3().setFromObject(glb.front);
            const fsz = new THREE.Vector3();
            fbox.getSize(fsz);
            if (fsz.y > 0) glassAspect = fsz.x / fsz.y;
            // The screen IS the model's front glass: flush, clipped by the
            // mesh's own outline, no slab. The plane path is only for the slab.
            if (screenGroup) phone.remove(screenGroup);
            screenGroup = null;
            screenMat = null;
            frontMesh = glb.front;
            measureFaceUV(frontMesh);
            if (process.env.NODE_ENV !== "production") {
              (window as unknown as { __phone3dFront?: THREE.Mesh }).__phone3dFront = frontMesh;
            }
            frontMesh.material = screenMaterial(videoTex ?? reelsTex);
            applyScreen(videoTex ?? reelsTex);
            modelReady = true;
          } else {
            mountScreen(glb.screen);
          }
          if (process.env.NODE_ENV !== "production") {
            (window as unknown as { __phone3dScreen?: ScreenSpec }).__phone3dScreen = glb.screen;
          }
        } else {
          mountScreen(SLAB_SCREEN);
        }
      });
    }).catch((err: unknown) => {
      if (process.env.NODE_ENV !== "production") console.warn("[phone3d] mount failed:", err);
    });
    phone.visible = false;
    scene.add(phone);

    let W = window.innerWidth;
    let H = window.innerHeight;
    let layout = readLayout();
    const resize = () => {
      W = window.innerWidth;
      H = window.innerHeight;
      renderer.setSize(W, H, false);
      camera.aspect = W / H;
      camera.fov = (2 * Math.atan(H / 2 / PERSPECTIVE_PX) * 180) / Math.PI;
      camera.updateProjectionMatrix();
      layout = readLayout();
    };
    resize();
    window.addEventListener("resize", resize);
    // Sections settle their heights after fonts and images land.
    const relayout = window.setTimeout(() => {
      layout = readLayout();
    }, 1500);

    const hidePhones = (hide: boolean) => {
      document
        .querySelectorAll<HTMLElement>("[data-scene-phone]")
        .forEach((el) => {
          el.style.visibility = hide ? "hidden" : "";
        });
    };
    let domHidden = false;
    let lastT = -1;
    // The seek is a TARGET that is re-applied whenever the video can take it.
    // Owner: *"the video isn't playing while scrolling"* — a one-shot seek
    // with a pending flag deadlocked after a stalled seek (no `seeked`), and
    // the words crossed out with the screen stuck on the first frame.
    let seekTarget = 0;
    const applySeek = () => {
      if (!video || video.readyState < 1 || video.seeking) return;
      if (Math.abs(video.currentTime - seekTarget) > 1 / 30) video.currentTime = seekTarget;
    };
    const seekWatch = window.setInterval(() => {
      if (video) {
        for (const ev of ["seeked", "canplay", "loadedmetadata", "progress"]) video.addEventListener(ev, applySeek);
        window.clearInterval(seekWatch);
      }
    }, 250);
    // `?phoneDebug=1`: a readout of target vs actual time, for the owner.
    const debug =
      typeof window !== "undefined" && new URLSearchParams(window.location.search).get("phoneDebug") === "1"
        ? (() => {
            const el = document.createElement("div");
            el.style.cssText =
              "position:fixed;left:8px;bottom:8px;z-index:60;padding:6px 8px;background:rgba(0,0,0,.75);color:#fff;font:12px/1.4 monospace;pointer-events:none;white-space:pre";
            document.body.appendChild(el);
            return el;
          })()
        : null;

    // ⚠️ THE PHONE PARKS, AND A PARKED PHONE COSTS NOTHING PER FRAME. The loop
    // below re-measures the layout every frame ON PURPOSE (see the note in
    // `frame`), but it used to do that on EVERY section of the page — three
    // `getBoundingClientRect`s and a `getComputedStyle` sixty times a second
    // while the visitor was still reading the hero, forcing a style/layout pass
    // each time. The phone can only ever exist while the statement, the word
    // stack or the ribbon is near the viewport, and an IntersectionObserver
    // answers that for free, off the main thread's measuring path. Inside that
    // window nothing changes: the layout is still read every single frame.
    //
    // ⚠️ THE FIRST TARGET IS THE STICKER, NOT ITS SECTION. Measured at 1440x900:
    // the statement section's top sits at exactly 900px, the bottom edge of the
    // first viewport, so watching the SECTION left the phone measuring from the
    // hero and saved nothing. The sticker is the box phase 1 actually tests
    // (`rectOf(L.sticker)` against the viewport), it keeps that box while the
    // 3D phone owns the slot (`visibility: hidden`, which an
    // IntersectionObserver ignores), and it is ~2 sections down.
    const liveMap = new Map<Element, boolean>();
    let live = false;
    const liveIo = new IntersectionObserver(
      (entries) => {
        for (const e of entries) liveMap.set(e.target, e.isIntersecting);
        const next = [...liveMap.values()].some(Boolean);
        // Fresh numbers on the way in, before the first frame that uses them.
        if (next && !live) layout = readLayout();
        live = next;
      },
      // A little slack on each side, so the phone is already measuring by the
      // time its first pose could be on screen.
      { rootMargin: "25% 0px" },
    );
    const observeLive = () => {
      for (const sel of ["[data-phone-sticker]", "#word-stack", "[data-brand-ribbon]"]) {
        const el = document.querySelector(sel);
        if (el && !liveMap.has(el)) {
          liveMap.set(el, false);
          liveIo.observe(el);
        }
      }
    };
    observeLive();

    let raf = 0;
    let lastInterlude = -1;
    let wasVisible = false;
    let prev = performance.now();
    const pinnedSince = { t: 0, was: false };
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(64, now - prev);
      prev = now;
      // A section that mounts late (a dynamic import, a hot reload) still has
      // to be observed, or `live` never turns on and the phone never appears.
      // `querySelector` costs no layout, and this stops the moment all three
      // are found.
      if (liveMap.size < 3) observeLive();
      // Parked: none of the three sections the phone can appear in is anywhere
      // near the viewport, so the pose is `hidden` whatever the numbers say.
      // Measure nothing, draw nothing, and leave the DOM phones alone.
      if (!live) {
        if (domHidden) {
          hidePhones(false);
          domHidden = false;
        }
        if (wasVisible) {
          renderer.clear();
          wasVisible = false;
          phone.visible = false;
          hit.style.display = "none";
        }
        return;
      }
      // ⚠️ RE-MEASURED EVERY FRAME. Owner: *"it going all over the place and
      // not sizing properly and going to different sections"* — a layout read
      // once at mount was stale whenever a section above finished laying out
      // later (fonts, images, a hot reload), and every keyframe then pointed
      // at the wrong scroll. Three rects a frame is nothing; a wrong one is
      // the phone over the hero.
      layout = readLayout();
      if (!layout) return;
      const { spin, tilt } = stepSpin(dt, now);
      // The levitation clock starts from rest the moment the ribbon pins.
      const scrollY = window.scrollY;
      const pinTopNow = layout.pinTop;
      const pinned = scrollY >= layout.rbTop - pinTopNow;
      if (pinned && !pinnedSince.was) pinnedSince.t = now;
      pinnedSince.was = pinned;
      const ph = pinned ? ((now - pinnedSince.t) / 4000) * Math.PI * 2 : 0;
      const hover = { y: -Math.sin(ph) * 8, rz: -Math.sin(ph) * 1.4 };

      const forced = process.env.NODE_ENV !== "production" ? (window as unknown as { __phone3d?: Partial<Pose> }).__phone3d : undefined;
      const p = forced ? { ...poseAt(layout, scrollY, W, H, spin, tilt, hover), ...forced } : poseAt(layout, scrollY, W, H, spin, tilt, hover);
      // The DOM phones hide while this one owns the rect.
      const wantHidden = p.visible && scrollY < layout.rbTop - pinTopNow;
      if (wantHidden !== domHidden) {
        hidePhones(wantHidden);
        domHidden = wantHidden;
      }
      if (process.env.NODE_ENV !== "production") {
        (window as unknown as { __phone3dState?: unknown }).__phone3dState = { scrollY, wsTop: layout.wsTop, rbTop: layout.rbTop, ...p };
      }
      phone.visible = p.visible;
      hit.style.display = p.interactive ? "block" : "none";
      if (!p.visible) {
        // ⚠️ CLEAR THE LAST FRAME. Skipping the render leaves the previous
        // drawing on the canvas — a ghost phone over whatever section is under
        // it (measured: the phone's box still read back on the checkerboard's
        // first frame). One clear on the way out, then nothing until it is
        // back.
        if (wasVisible) renderer.clear();
        wasVisible = false;
        return;
      }
      wasVisible = true;

      if (outline) {
        const o = p.outline ?? 0;
        outline.visible = o > 0.001;
        outline.scale.setScalar(1 + 0.06 * o);
      }
      phone.position.set(p.x - W / 2, H / 2 - p.y, 0);
      phone.scale.setScalar(p.h);
      phone.rotation.set(deg(p.rx), deg(p.ry), deg(p.rz));
      if (p.interactive) {
        const w = p.h * ASPECT;
        hit.style.transform = `translate(${p.x - w / 2}px, ${p.y - p.h / 2}px)`;
        hit.style.width = `${w}px`;
        hit.style.height = `${p.h}px`;
      }
      // The glass shows the recording in the word stack and the drawn reels
      // on the ribbon; the screen's map follows the pose.
      {
        // Inside an interlude the glass is the composite: the frame the
        // footage stopped on, the dark water over it, the paragraph on that.
        // At either edge of the window the water's cover is 0, so the
        // composite IS the video frame and the swap has nothing to jump.
        const k = p.interlude ?? -1;
        const inInterlude = k >= 0 && p.screen === "video";
        if (k !== lastInterlude) {
          lastInterlude = k;
          if (k >= 0) interludeScreen.readTokens();
        }
        // Every frame, inside a window or not: this is what pauses the
        // picture of the interlude that just closed.
        const media = interludeMedia.at(inInterlude ? k : -1);
        if (inInterlude) {
          interludeScreen.draw(
            video,
            copy.current[k] ?? { heading: "", body: "" },
            p.interludeQ ?? 0,
            media,
          );
          if (process.env.NODE_ENV !== "production") {
            // Dev only: the proof harness waits for the composite to have
            // actually drawn — under SwiftShader this loop runs at ~5fps.
            (window as unknown as { __interludeDraws?: number }).__interludeDraws =
              ((window as unknown as { __interludeDraws?: number }).__interludeDraws ?? 0) + 1;
          }
        }
        // ⚠️ THE GLASS STOPS MIRRORING THE ROOM WHILE IT IS UNDER WATER, and
        // this is not a nicety. At the tuned roughness the two key lights lay
        // a broad specular sweep across the top half of the screen. Over the
        // recording it is the highlight the owner asked for; over near-black
        // water it IS the picture — measured on the first capture pass, the
        // navy read as pale grey-lavender and the white heading came back at
        // (192,193,207) on a (129,129,140) ground. Rougher glass scatters that
        // sweep instead of mirroring it. Ramped by the water's own cover, so
        // it is a pure map of scroll and reverses with everything else.
        if (frontMesh) {
          const wet = inInterlude ? interludeWater(p.interludeQ ?? 0) : 0;
          const mat = frontMesh.material as THREE.MeshPhysicalMaterial;
          const want = SCREEN_ROUGHNESS.dry + (SCREEN_ROUGHNESS.wet - SCREEN_ROUGHNESS.dry) * wet;
          if (Math.abs(mat.roughness - want) > 0.002) {
            mat.roughness = want;
            mat.clearcoat = lerp(SCREEN_CLEARCOAT.dry, SCREEN_CLEARCOAT.wet, wet);
            mat.envMapIntensity = lerp(SCREEN_ENVMAP.dry, SCREEN_ENVMAP.wet, wet);
          }
        }
        const want = inInterlude
          ? interludeScreen.texture
          : p.screen === "reels"
            ? reelsTex
            : videoTex ?? reelsTex;
        if (want !== currentTex) {
          currentTex = want;
          applyScreen(want);
        }
      }
      if (p.screen === "video" && video) {
        seekTarget = Math.min(p.t, Math.max(0, (video.duration || p.t) - 0.05));
        applySeek();
        lastT = p.t;
      }
      if (debug) {
        debug.textContent =
          `phone3d ${p.screen} target ${p.t.toFixed(2)}s` +
          (video ? ` | video t ${video.currentTime.toFixed(2)} rs ${video.readyState} seeking ${video.seeking} src ${(video.currentSrc || "").split("/").pop()}` : " | no video") +
          ` | pose ${Math.round(p.x)},${Math.round(p.y)} h${Math.round(p.h)}`;
      }
      // The drawn reels: the timeline's seconds map onto reel indices — one
      // reel per `REEL_SECONDS` from the `reels` cue.
      if (p.screen === "reels" && reels) reels.step((p.t - SCREEN_CUES.reels) / REEL_SECONDS, dt);
      renderer.render(scene, camera);
      // The statement's sticker <img> hides itself while this is set — and it
      // is set only after the loaded model has actually been drawn, so the
      // photo stays until the 3D phone is really there. Owner: *"why is the
      // phone image still there"* (both showing) and *"Why isn't the phone
      // sticker there?"* (neither).
      if (modelReady && document.documentElement.dataset.phone3d !== "live") {
        document.documentElement.dataset.phone3d = "live";
      }
    };
    raf = requestAnimationFrame(frame);
    if (process.env.NODE_ENV !== "production") {
      // Dev only: poke the screen texture's UV transform to settle orientation.
      (window as unknown as { __phone3dUV?: (o: { rotation: number; rx: number; ry: number; ox: number; oy: number }) => void }).__phone3dUV = (o) => {
        const tex = currentTex;
        if (!tex) return;
        tex.matrixAutoUpdate = true;
        tex.center.set(0.5, 0.5);
        tex.rotation = o.rotation;
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(o.rx, o.ry);
        tex.offset.set(o.ox, o.oy);
        tex.needsUpdate = true;
      };
      // Dev only: the drawn phone's bounding box in viewport px, from the
      // canvas's alpha — what the proof harness compares to the target rect.
      (window as unknown as { __phone3dBBox?: () => number[] | null }).__phone3dBBox = () => {
        const c = renderer.domElement;
        const gl = renderer.getContext();
        const w = c.width;
        const h = c.height;
        const px = new Uint8Array(w * h * 4);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
        let minx = w, maxx = -1, miny = h, maxy = -1;
        for (let y = 0; y < h; y += 2) {
          for (let x = 0; x < w; x += 2) {
            if (px[(y * w + x) * 4 + 3] > 40) {
              if (x < minx) minx = x;
              if (x > maxx) maxx = x;
              if (y < miny) miny = y;
              if (y > maxy) maxy = y;
            }
          }
        }
        if (maxx < 0) return null;
        const k = c.width / window.innerWidth;
        // readPixels is bottom-up.
        return [minx / k, (h - 1 - maxy) / k, (maxx - minx) / k, (maxy - miny) / k];
      };
      // Dev only: render the phone front-on at `h` px and hand back the
      // pixels, for re-cutting the DOM scenes' frame from the same object.
      (window as unknown as { __phone3dSnapshot?: (h: number) => string }).__phone3dSnapshot = (h: number) => {
        phone.visible = true;
        phone.position.set(0, 0, 0);
        phone.scale.setScalar(h);
        phone.rotation.set(0, 0, 0);
        if (screenGroup) screenGroup.visible = false;
        renderer.render(scene, camera);
        const url = renderer.domElement.toDataURL("image/png");
        if (screenGroup) screenGroup.visible = true;
        return url;
      };
    }

    return () => {
      disposed = true;
      delete document.documentElement.dataset.phone3d;
      renderer.domElement.removeEventListener("webglcontextlost", onLost);
      cancelAnimationFrame(raf);
      window.clearTimeout(relayout);
      window.removeEventListener("resize", resize);
      liveIo.disconnect();
      hidePhones(false);
      pmrem.dispose();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose?.();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat?.dispose?.();
      });
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      window.clearInterval(seekWatch);
      interludeMedia.dispose();
      debug?.remove();
      if (video) {
        for (const ev of ["seeked", "canplay", "loadedmetadata", "progress"]) video.removeEventListener(ev, applySeek);
        video.removeAttribute("src");
        video.load();
      }
    };
  }, [reduced, stepSpin]);

  if (reduced) return null;
  return (
    <div
      ref={hostRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-40 [&>canvas]:block [&>canvas]:h-full [&>canvas]:w-full"
    >
      {/* The drag surface: only shown while the phone is on the ribbon's axis,
          sized to the phone. `touch-action: pan-y` leaves vertical scrolling
          to the page. It carries no text: the phone is decorative. */}
      <div
        ref={hitRef}
        tabIndex={0}
        className="absolute start-0 top-0 hidden cursor-grab touch-pan-y select-none active:cursor-grabbing"
        style={{ pointerEvents: "auto" }}
      />
    </div>
  );
}
