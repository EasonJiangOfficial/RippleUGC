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
 *   2. WORD STACK          hidden. The scenes are DOM.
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
 * `public/landing/devices/phone-screen.mp4`, scrubbed: `currentTime` follows
 * the timeline, the texture updates when a frame lands. The file must be
 * seekable per frame — every frame a keyframe — or scrubbing stalls:
 *
 *   ffmpeg -i in.mov -vf scale=720:-2 -g 1 -c:v libx264 -crf 23 -an \
 *          -movflags +faststart public/landing/devices/phone-screen.mp4
 *
 * The shipped file is a PLACEHOLDER (nine reel stills, 1.2s each) until the
 * owner's recording of a real iPhone (saved grid → home → Instagram → reels)
 * arrives; `SCREEN_CUES` says which second each beat lands on and is the one
 * place to retune when it does.
 */

import { useEffect, useRef } from "react";
import { useReducedMotion } from "framer-motion";
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

import {
  WORD_STACK_FLOOD,
  floodProgress,
} from "./word-stack-motion";

/** Camera distance in px — the DOM scenes' `perspective: 1600px`. */
const PERSPECTIVE_PX = 1600;

/** The phone's proportions: the iPhone 15's 71.6 × 147.6 × 7.8 mm. */
const ASPECT = 71.6 / 147.6;
const DEPTH = 7.8 / 71.6;
/** Corner radius of the body, as a fraction of its width. */
const CORNER = 0.15;
/** The screen's inset from the body edge, fraction of width. */
const BEZEL = 0.038;

/** Resting attitude in the ribbon, degrees. Matches the old DOM phone. */
const REST = { y: -7, z: 3 } as const;

/** The ribbon phone's height: a fraction of the viewport height. */
const RIBBON_HEIGHT = { wide: 0.66, compact: 0.52 } as const;
const COMPACT_MAX_WIDTH = 639;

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
const GLB_SRC = "/landing/devices/iphone15.glb";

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

/** A small tiling noise texture for the satin back. */
function noiseTexture(): THREE.Texture {
  const size = 128;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 200 + Math.random() * 55;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(6, 12);
  return t;
}

/** A brushed-metal normal map: fine horizontal streaks, tiling. */
function brushedNormal(): THREE.Texture {
  const size = 256;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    // One random slope per row, jittered along it: a streak.
    const base = (Math.random() - 0.5) * 60;
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const j = base + (Math.random() - 0.5) * 14;
      img.data[i] = 128;
      img.data[i + 1] = Math.max(0, Math.min(255, 128 + j));
      img.data[i + 2] = 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(4, 8);
  return t;
}

/**
 * The procedural iPhone 15 (blue), 1 unit tall, centred on the origin, facing
 * +Z. Everything but the screen; the screen is added by the caller so it can
 * be shared with a loaded GLB.
 *
 * Owner, 2026-09-03, with four photos of the real device: *"Make sure the 3D
 * model of the phone has buttons and looks good from the angles. It looks
 * actually realistic, like what the phone looks like. The phone model is the
 * iPhone 15 Blue."* What is modelled, against those photos: the flat satin
 * blue-grey rails; the near-white powder-blue back with a soft gloss; the
 * raised rounded-square camera bump with two diagonal lenses in black rings,
 * a flash and a mic dot; the mute switch and the two volume pills on the left
 * rail and the power pill on the right; the bottom edge with the USB-C port
 * centred, six speaker holes each side and the two screws; the flat black
 * display bezel with the Dynamic Island. Proportions are the real ones
 * (71.6 × 147.6 × 7.8 mm), so the buttons sit where a hand expects them.
 */
function buildBody(): THREE.Group {
  const g = new THREE.Group();
  const h = 1;
  const w = h * ASPECT;
  const d = w * DEPTH;
  const r = w * CORNER;
  const mm = h / 147.6; // one millimetre

  // Owner, on the first render: *"looks too fake. It looks like a plastic
  // model… the back isn't really filled in correctly… The front also needs to
  // look like glass."* So: brushed aluminium rails (a procedural streak normal
  // map gives the anisotropic grain), a frosted-glass back in the powder blue
  // with a soft sheen, and a real glass front — a reflective slab over the
  // screen that carries the room's highlight as the phone turns.
  const railMat = new THREE.MeshPhysicalMaterial({
    color: 0x8fa3b8,
    metalness: 0.9,
    roughness: 0.35,
    normalMap: brushedNormal(),
    normalScale: new THREE.Vector2(0.18, 0.18),
    clearcoat: 0.2,
    clearcoatRoughness: 0.4,
    envMapIntensity: 1.3,
  });
  const backMat = new THREE.MeshPhysicalMaterial({
    color: 0xcfe1f2,
    metalness: 0.0,
    roughness: 0.55,
    roughnessMap: noiseTexture(),
    clearcoat: 0.6,
    clearcoatRoughness: 0.4,
    sheen: 0.35,
    sheenRoughness: 0.6,
    sheenColor: new THREE.Color(0xffffff),
    envMapIntensity: 1.0,
  });
  const black = new THREE.MeshPhysicalMaterial({
    color: 0x07090c,
    metalness: 0,
    roughness: 0.05,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
    ior: 1.5,
    envMapIntensity: 1.2,
  });
  const matte = new THREE.MeshStandardMaterial({ color: 0x0b0d10, roughness: 0.7, metalness: 0.2 });

  // The rails: an extruded rounded rect with bevelled edges. The flat sides
  // are what the real 15 has; the bevel is just enough to catch a rim light.
  const bevel = d * 0.22;
  const body = new THREE.Mesh(
    new THREE.ExtrudeGeometry(roundedRect(w, h, r), {
      depth: d - bevel * 2,
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel * 0.85,
      bevelSegments: 4,
      curveSegments: 28,
    }),
    railMat,
  );
  body.position.z = -(d - bevel * 2) / 2;
  g.add(body);

  // The back panel, a hair proud of the rails so it reads as glass on metal.
  const back = new THREE.Mesh(shapePlane(w * 0.975, h * 0.988, r * 0.9), backMat);
  back.rotation.y = Math.PI;
  back.position.z = -d / 2 - 0.0006;
  g.add(back);

  // The camera bump: top-LEFT as seen from the back, so +X in the phone's own
  // frame (the back is viewed through a half-turn about Y).
  const bumpSize = 36 * mm;
  const bumpX = w / 2 - bumpSize / 2 - 4 * mm;
  const bumpY = h / 2 - bumpSize / 2 - 4 * mm;
  const bumpDepth = 2.2 * mm;
  const bump = new THREE.Mesh(
    new THREE.ExtrudeGeometry(roundedRect(bumpSize, bumpSize, bumpSize * 0.32), {
      depth: bumpDepth,
      bevelEnabled: true,
      bevelThickness: 0.6 * mm,
      bevelSize: 0.6 * mm,
      bevelSegments: 3,
      curveSegments: 20,
    }),
    new THREE.MeshPhysicalMaterial({
      color: 0xd6e4f1,
      metalness: 0.05,
      roughness: 0.3,
      clearcoat: 0.8,
      clearcoatRoughness: 0.25,
    }),
  );
  bump.rotation.y = Math.PI;
  bump.position.set(bumpX, bumpY, -d / 2);
  g.add(bump);

  const ringMat = new THREE.MeshPhysicalMaterial({ color: 0x15181c, metalness: 0.6, roughness: 0.35 });
  const lensMat = new THREE.MeshPhysicalMaterial({
    color: 0x0a1626,
    metalness: 0.3,
    roughness: 0.06,
    clearcoat: 1,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.5,
  });
  const lensR = 6.2 * mm;
  const lensFace = -d / 2 - bumpDepth - 0.6 * mm;
  for (const [ox, oy] of [
    [-7.5 * mm, 7.5 * mm],
    [7.5 * mm, -7.5 * mm],
  ]) {
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(lensR * 1.3, lensR * 1.3, 1.2 * mm, 40), ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.set(bumpX + ox, bumpY + oy, lensFace - 0.6 * mm);
    g.add(ring);
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(lensR, lensR, 0.6 * mm, 40), lensMat);
    lens.rotation.x = Math.PI / 2;
    lens.position.set(bumpX + ox, bumpY + oy, lensFace - 1.3 * mm);
    g.add(lens);
  }
  const flash = new THREE.Mesh(
    new THREE.CylinderGeometry(2.6 * mm, 2.6 * mm, 0.4 * mm, 24),
    new THREE.MeshPhysicalMaterial({ color: 0xf1ecdc, roughness: 0.25, clearcoat: 1 }),
  );
  flash.rotation.x = Math.PI / 2;
  flash.position.set(bumpX + 8.5 * mm, bumpY + 9 * mm, lensFace - 0.2 * mm);
  g.add(flash);
  const mic = new THREE.Mesh(new THREE.CylinderGeometry(0.9 * mm, 0.9 * mm, 0.4 * mm, 16), matte);
  mic.rotation.x = Math.PI / 2;
  mic.position.set(bumpX - 9 * mm, bumpY - 9 * mm, lensFace - 0.2 * mm);
  g.add(mic);

  // The buttons: pills standing proud of the rails. Left rail (−X, front
  // view): mute switch, volume up, volume down. Right rail: power. Heights are
  // measured from the top of the device, as on the real phone.
  const button = (x: number, top: number, len: number, wide: number) => {
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(wide / 2, len - wide, 4, 12), railMat);
    m.position.set(x, h / 2 - top - len / 2, 0);
    return m;
  };
  const proud = 0.9 * mm;
  const pillW = d * 0.42;
  g.add(button(-(w / 2) - proud + pillW / 2, 27 * mm, 5.5 * mm, pillW));
  g.add(button(-(w / 2) - proud + pillW / 2, 38 * mm, 11 * mm, pillW));
  g.add(button(-(w / 2) - proud + pillW / 2, 52 * mm, 11 * mm, pillW));
  g.add(button(w / 2 + proud - pillW / 2, 42 * mm, 17 * mm, pillW));

  // The bottom edge: the USB-C port centred, six speaker holes each side, two
  // screws beside the port. Flat details facing −Y.
  const down = (mesh: THREE.Mesh) => {
    mesh.rotation.x = Math.PI / 2;
    mesh.position.y = -h / 2 - 0.0005;
    return mesh;
  };
  const port = down(new THREE.Mesh(shapePlane(9 * mm, d * 0.45, d * 0.2), matte));
  port.position.x = 0;
  g.add(port);
  for (const side of [-1, 1]) {
    for (let k = 0; k < 6; k++) {
      const hole = down(new THREE.Mesh(new THREE.CircleGeometry(0.55 * mm, 12), matte));
      hole.position.x = side * (10 * mm + k * 1.9 * mm);
      g.add(hole);
    }
    const screw = down(new THREE.Mesh(new THREE.CircleGeometry(0.7 * mm, 12), matte));
    screw.position.x = side * 7 * mm;
    g.add(screw);
  }

  // The front: black glass edge to edge, which is also the bezel around the
  // screen; the island is a pill of absolute black a hair above the screen.
  const glass = new THREE.Mesh(shapePlane(w * 0.975, h * 0.988, r * 0.9), black);
  glass.position.z = d / 2 + 0.0006;
  g.add(glass);

  const islandW = 26 * mm;
  const islandH = 7 * mm;
  const island = new THREE.Mesh(
    shapePlane(islandW, islandH, islandH / 2),
    new THREE.MeshBasicMaterial({ color: 0x000000 }),
  );
  island.position.set(0, h / 2 - 11 * mm, d / 2 + 0.0024);
  g.add(island);

  return g;
}

/**
 * The screen: a rounded plane just inside the bezel, carrying the video. Sits
 * between the glass and the island.
 */
function buildScreen(video: HTMLVideoElement): THREE.Mesh {
  const h = 1;
  const w = h * ASPECT;
  const d = w * DEPTH;
  const sw = w * (1 - BEZEL * 2);
  const sh = h * (1 - BEZEL * 2 * ASPECT);
  const tex = new THREE.VideoTexture(video);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  const screen = new THREE.Mesh(
    shapePlane(sw, sh, sw * 0.13),
    new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }),
  );
  screen.position.z = d / 2 + 0.0016;
  // The cover glass: a near-clear reflective slab over the whole front, so the
  // room's highlight sweeps across the screen as the phone turns.
  const cover = new THREE.Mesh(
    shapePlane(w * 0.975, h * 0.988, w * CORNER * 0.9),
    new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      metalness: 0.0,
      roughness: 0.04,
      transmission: 1,
      thickness: 0.2,
      ior: 1.5,
      transparent: true,
      opacity: 1,
      clearcoat: 1,
      clearcoatRoughness: 0.02,
      envMapIntensity: 1.4,
      depthWrite: false,
    }),
  );
  cover.position.z = d / 2 + 0.003;
  screen.add(cover);
  cover.position.z = 0.0014;
  return screen;
}

/** Try the drop-in GLB; resolve null when it is not there. */
async function loadModel(): Promise<THREE.Group | null> {
  try {
    const head = await fetch(GLB_SRC, { method: "HEAD" });
    if (!head.ok) return null;
    const gltf = await new GLTFLoader().loadAsync(GLB_SRC);
    const root = gltf.scene;
    // Normalise: 1 unit tall, centred, facing +Z (the GLB's own +Z).
    const box = new THREE.Box3().setFromObject(root);
    const size = new THREE.Vector3();
    const centre = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(centre);
    root.position.sub(centre);
    const g = new THREE.Group();
    g.add(root);
    g.scale.setScalar(1 / size.y);
    return g;
  } catch {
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
  /** Seconds into the screen video. */
  t: number;
  /** The pointer can spin it. */
  interactive: boolean;
};

type Layout = {
  nav: number;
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
  const rb = front?.closest("section") ?? null;
  if (!ws || !rb) return null;
  const nav =
    Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue("--nav-height"),
    ) || 56;
  const wsR = ws.getBoundingClientRect();
  const rbR = rb.getBoundingClientRect();
  const phones = ws.querySelectorAll<HTMLElement>("[data-scene-phone]");
  return {
    nav,
    wsTop: wsR.top + window.scrollY,
    wsH: wsR.height,
    rbTop: rbR.top + window.scrollY,
    rbH: rbR.height,
    // The last scene's phone is the one that lifts off; every scene phone
    // shares the same well, so any of them gives the rect.
    scenePhone: (phones[phones.length - 1]?.firstElementChild as HTMLElement) ?? null,
    stage: ws.querySelector<HTMLElement>("[data-word-stack-stage]"),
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
  hover: { y: number; rz: number },
): Pose {
  const hidden: Pose = { visible: false, x: 0, y: 0, h: 1, rx: 0, ry: 0, rz: 0, t: 0, interactive: false };
  const restH = H * (W <= COMPACT_MAX_WIDTH ? RIBBON_HEIGHT.compact : RIBBON_HEIGHT.wide);
  const centre = { x: W / 2, y: L.nav + (H - L.nav) / 2 };

  // 4. The ribbon, from the pixel its frame pins on.
  const rbPin = L.rbTop - L.nav;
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
      rx: 0,
      ry: REST.y + spin + exit * 720,
      rz: REST.z + hover.rz,
      t: reelT,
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
    const screenT = lerp(SCREEN_CUES.saved, SCREEN_CUES.reels, t);
    return {
      visible: true,
      x: lerp(s.x, centre.x, t),
      y: lerp(s.y, centre.y, t) - Math.sin(Math.PI * t) * s.h * 0.12,
      h: lerp(s.h, restH, t),
      rx: 360 * t,
      ry: (360 + REST.y) * t,
      rz: REST.z * t,
      t: screenT,
      interactive: false,
    };
  }

  // 2. Inside the word stack: the DOM scenes own the phone.
  if (scrollY >= L.wsTop) return hidden;

  // 1. From the statement's sticker to the first scene phone. The statement
  //    writes its exit (0..1) on its own section; the sticker hides itself
  //    past exit 0.02 but keeps its box. This phone appears there, spins a
  //    turn, and lands on scene 0's PINNED rect — computed from the scene
  //    phone's offset inside its stage plus the stage's pinned top, because
  //    the stage is still sliding up while this runs — then holds until the
  //    stage pins and the DOM phone takes over.
  if (L.sticker && L.scenePhone && L.stage) {
    const exit = Number.parseFloat(
      L.sticker.closest("[data-statement-progress]")?.getAttribute("data-statement-progress") ?? "",
    );
    if (!Number.isFinite(exit) || exit < STICKER_HANDOFF[0]) return hidden;
    const a = rectOf(L.sticker);
    const ph = L.scenePhone.getBoundingClientRect();
    const st = L.stage.getBoundingClientRect();
    const b = {
      x: ph.left - st.left + ph.width / 2,
      y: L.nav + (ph.top - st.top) + ph.height / 2,
      h: ph.height,
    };
    const angle = Number.parseFloat(L.sticker.dataset.rotate ?? "0") || 0;
    const t = easeInOut(clamp01((exit - STICKER_HANDOFF[0]) / (STICKER_HANDOFF[1] - STICKER_HANDOFF[0])));
    return {
      visible: true,
      x: lerp(a.x, b.x, t),
      y: lerp(a.y, b.y, t),
      h: lerp(a.h, b.h, t),
      rx: 0,
      ry: 360 * t,
      rz: lerp(angle, 0, t),
      t: SCREEN_CUES.saved,
      interactive: false,
    };
  }
  return hidden;
}

/** Pointer drag → degrees about Y, with a throw and a settle back to rest. */
function useDragSpin(hit: React.RefObject<HTMLDivElement | null>) {
  const spin = useRef(0);
  const vel = useRef(0);
  const dragging = useRef(false);
  const idleSince = useRef(0);
  const last = useRef({ x: 0, t: 0 });

  useEffect(() => {
    const el = hit.current;
    if (!el) return;
    const down = (e: PointerEvent) => {
      dragging.current = true;
      vel.current = 0;
      last.current = { x: e.clientX, t: e.timeStamp };
      el.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!dragging.current) return;
      const dx = e.clientX - last.current.x;
      const dt = Math.max(1, e.timeStamp - last.current.t);
      const dDeg = dx * 0.45;
      spin.current += dDeg;
      vel.current = dDeg / dt;
      last.current = { x: e.clientX, t: e.timeStamp };
    };
    const up = (e: PointerEvent) => {
      if (!dragging.current) return;
      dragging.current = false;
      idleSince.current = performance.now();
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
  }, [hit]);

  /** Advance the physics by `dt` ms and return the current turn. */
  const step = (dt: number, now: number) => {
    if (!dragging.current) {
      // The throw: velocity decays over ~1s.
      if (Math.abs(vel.current) > 0.0005) {
        spin.current += vel.current * dt;
        vel.current *= Math.pow(0.05, dt / 1000);
      } else if (now - idleSince.current > 2000 && Math.abs(spin.current) > 0.05) {
        // Ease home once left alone.
        spin.current *= Math.pow(0.02, dt / 1000);
      }
    }
    return spin.current;
  };
  return step;
}

export default function Phone3D() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const hitRef = useRef<HTMLDivElement | null>(null);
  const reduced = useReducedMotion() ?? false;
  const stepSpin = useDragSpin(hitRef);

  useEffect(() => {
    if (reduced) return;
    const host = hostRef.current;
    const hit = hitRef.current;
    if (!host || !hit) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: "high-performance" });
    } catch {
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    const key = new THREE.DirectionalLight(0xfff4e6, 2.2);
    key.position.set(-0.6, 1, 1.2);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xcfe1ff, 1.4);
    rim.position.set(1.2, 0.2, -0.8);
    scene.add(rim);
    const fill = new THREE.HemisphereLight(0xffffff, 0x223355, 0.5);
    scene.add(fill);

    const camera = new THREE.PerspectiveCamera(30, 1, 1, PERSPECTIVE_PX * 4);
    camera.position.z = PERSPECTIVE_PX;

    // The screen video. Never plays; it is seeked.
    const video = document.createElement("video");
    video.src = SCREEN_SRC;
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";
    video.load();

    const phone = new THREE.Group();
    // ZXY: rotateZ · rotateX · rotateY, the same composition the DOM phone had.
    phone.rotation.order = "ZXY";
    const body = buildBody();
    phone.add(body);
    phone.add(buildScreen(video));
    phone.visible = false;
    scene.add(phone);

    let disposed = false;
    void loadModel().then((glb) => {
      if (disposed || !glb) return;
      phone.remove(body);
      phone.add(glb);
    });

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
    let seekPending = false;
    video.addEventListener("seeked", () => {
      seekPending = false;
    });

    let raf = 0;
    let prev = performance.now();
    const pinnedSince = { t: 0, was: false };
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(64, now - prev);
      prev = now;
      if (!layout) {
        layout = readLayout();
        return;
      }
      const spin = stepSpin(dt, now);
      // The levitation clock starts from rest the moment the ribbon pins.
      const scrollY = window.scrollY;
      const pinned = scrollY >= layout.rbTop - layout.nav;
      if (pinned && !pinnedSince.was) pinnedSince.t = now;
      pinnedSince.was = pinned;
      const ph = pinned ? ((now - pinnedSince.t) / 4000) * Math.PI * 2 : 0;
      const hover = { y: -Math.sin(ph) * 8, rz: -Math.sin(ph) * 1.4 };

      const forced = process.env.NODE_ENV !== "production" ? (window as unknown as { __phone3d?: Partial<Pose> }).__phone3d : undefined;
      const p = forced ? { ...poseAt(layout, scrollY, W, H, spin, hover), ...forced } : poseAt(layout, scrollY, W, H, spin, hover);
      // The DOM phones hide while this one owns the rect.
      const wantHidden = p.visible && scrollY < layout.rbTop - layout.nav;
      if (wantHidden !== domHidden) {
        hidePhones(wantHidden);
        domHidden = wantHidden;
      }
      if (process.env.NODE_ENV !== "production") {
        (window as unknown as { __phone3dState?: unknown }).__phone3dState = { scrollY, wsTop: layout.wsTop, rbTop: layout.rbTop, ...p };
      }
      phone.visible = p.visible;
      hit.style.display = p.interactive ? "block" : "none";
      if (!p.visible) return;

      phone.position.set(p.x - W / 2, H / 2 - p.y, 0);
      phone.scale.setScalar(p.h);
      phone.rotation.set(deg(p.rx), deg(p.ry), deg(p.rz));
      if (p.interactive) {
        const w = p.h * ASPECT;
        hit.style.transform = `translate(${p.x - w / 2}px, ${p.y - p.h / 2}px)`;
        hit.style.width = `${w}px`;
        hit.style.height = `${p.h}px`;
      }
      if (video.readyState >= 1 && !seekPending && Math.abs(p.t - lastT) > 1 / 30) {
        seekPending = true;
        lastT = p.t;
        video.currentTime = Math.min(p.t, Math.max(0, (video.duration || p.t) - 0.05));
      }
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(relayout);
      window.removeEventListener("resize", resize);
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
      video.removeAttribute("src");
      video.load();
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
        className="absolute start-0 top-0 hidden cursor-grab touch-pan-y select-none active:cursor-grabbing"
        style={{ pointerEvents: "auto" }}
      />
    </div>
  );
}
