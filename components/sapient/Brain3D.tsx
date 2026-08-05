"use client";
/* eslint-disable react/no-unknown-property -- react-three-fiber uses three.js
   props (intensity, position, args, …) on lowercase intrinsic elements. */

/**
 * Brain3D — a real, draggable 3D brain (three.js / react-three-fiber) with an
 * fMRI-style activation heatmap painted across the cortical surface and a
 * creator-selectable colour "vibe".
 *
 * Honesty: the Sapient API exposes only the 7 Yeo networks (no per-voxel fMRI —
 * fmri_url is null even with include_fmri), so the per-vertex pattern is a
 * STYLIZED cortical map. What's data-driven is the overall warmth: a more
 * activated video glows warmer. Loads /models/brain.glb (MIT — see
 * brain.glb.LICENSE.txt). Default-exported for dynamic(ssr:false) (r3f can't SSR).
 */
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { OrbitControls, useGLTF } from "@react-three/drei";
import * as THREE from "three";

type Vibe = "fmri" | "neon" | "thermal" | "mono";

const VIBES: Record<Vibe, { label: string; stops: [number, number, number][] }> = {
  fmri: { label: "fMRI", stops: [[0.03, 0.05, 0.16], [0.08, 0.28, 0.66], [0.13, 0.74, 0.86], [0.45, 0.85, 0.42], [0.98, 0.82, 0.22], [0.99, 0.27, 0.18]] },
  neon: { label: "Neon", stops: [[0.05, 0.02, 0.12], [0.35, 0.05, 0.55], [0.85, 0.10, 0.75], [0.95, 0.25, 0.55], [0.20, 0.85, 0.95], [0.85, 0.98, 1.0]] },
  thermal: { label: "Thermal", stops: [[0.02, 0.02, 0.04], [0.30, 0.02, 0.02], [0.85, 0.18, 0.0], [0.98, 0.55, 0.05], [0.99, 0.88, 0.30], [1.0, 1.0, 0.92]] },
  mono: { label: "Mono", stops: [[0.04, 0.05, 0.10], [0.10, 0.13, 0.26], [0.22, 0.27, 0.50], [0.45, 0.52, 0.80], [0.78, 0.83, 0.98], [1.0, 1.0, 1.0]] },
};

type NetMap = Record<string, number | null | undefined>;
const NETWORKS = ["Limbic", "Visual", "Somatomotor", "Default Mode", "Frontoparietal", "Dorsal Attention", "Ventral Attention"];

const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));
/** z-score (~ -2..3) → 0..1 intensity. */
const z01 = (z: number): number => clamp01((z + 1.2) / 3.2);

function heat(t: number, stops: [number, number, number][], c: THREE.Color): void {
  const x = clamp01(t);
  const seg = x * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(seg));
  const f = seg - i;
  const a = stops[i], b = stops[i + 1];
  c.setRGB(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f);
}

function BrainMesh({ warmth, idle, vibe }: { warmth: number; idle: boolean; vibe: Vibe }) {
  const { scene } = useGLTF("/models/brain.glb");
  const root = useMemo(() => scene.clone(true), [scene]);
  const phase = useRef(0);
  const acc = useRef(0);

  // Per-mesh: precompute each vertex's normalized position (once), attach a
  // color attribute, swap in a vertex-colored material.
  const meshes = useMemo(() => {
    const out: { geom: THREE.BufferGeometry; np: Float32Array }[] = [];
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !mesh.geometry?.attributes?.position) return;
      const geom = mesh.geometry;
      const pos = geom.attributes.position;
      const n = pos.count;
      geom.computeBoundingBox();
      const bb = geom.boundingBox!;
      const cx = (bb.min.x + bb.max.x) / 2, cy = (bb.min.y + bb.max.y) / 2, cz = (bb.min.z + bb.max.z) / 2;
      const inv = 6 / (Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z) || 1);
      const np = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        np[i * 3] = (pos.getX(i) - cx) * inv;
        np[i * 3 + 1] = (pos.getY(i) - cy) * inv;
        np[i * 3 + 2] = (pos.getZ(i) - cz) * inv;
      }
      geom.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      mesh.material = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.32,
        metalness: 0.0,
        emissive: new THREE.Color(0x05060f),
        emissiveIntensity: 0.35,
      });
      out.push({ geom, np });
    });
    return out;
  }, [root]);

  const recolor = useMemo(() => {
    const c = new THREE.Color();
    const stops = VIBES[vibe].stops;
    return (w: number, ph: number) => {
      for (const { geom, np } of meshes) {
        const col = geom.attributes.color as THREE.BufferAttribute;
        const arr = col.array as Float32Array;
        const n = col.count;
        for (let i = 0; i < n; i++) {
          const px = np[i * 3], py = np[i * 3 + 1], pz = np[i * 3 + 2];
          const nz = 0.36 * Math.sin(px * 1.0 + pz * 0.6 + 1.3 + ph)
            + 0.30 * Math.sin(py * 1.3 + px * 0.5 + ph * 0.7)
            + 0.22 * Math.sin(pz * 1.7 + py * 0.9 + 2.1)
            + 0.14 * Math.sin((px + py + pz) * 0.9 + ph * 0.5);
          const t = clamp01(0.5 + nz * 0.95 + (w - 0.5) * 0.6);
          heat(t, stops, c);
          arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b;
        }
        col.needsUpdate = true;
      }
    };
  }, [meshes, vibe]);

  // Static (results) → recolor on warmth/vibe change. Idle (hero) → drift.
  useEffect(() => { recolor(warmth, phase.current); }, [recolor, warmth]);
  useFrame((_, dt) => {
    if (!idle) return;
    phase.current += dt * 0.25;
    acc.current += dt;
    if (acc.current < 0.09) return; // throttle the full-mesh recolor
    acc.current = 0;
    recolor(warmth, phase.current);
  });

  return <primitive object={root} />;
}

function Scene({ warmth, idle, vibe }: { warmth: number; idle: boolean; vibe: Vibe }) {
  return (
    <>
      <ambientLight intensity={0.45} />
      <directionalLight position={[4, 6, 5]} intensity={1.25} />
      <directionalLight position={[-5, 1, -2]} intensity={0.5} color="#3b82f6" />
      <pointLight position={[0, -3, 4]} intensity={0.5} color="#60a5fa" />
      <spotLight position={[0, 4, -6]} angle={0.8} penumbra={1} intensity={0.9} color="#60a5fa" />
      <Suspense fallback={null}>
        <FittedBrain warmth={warmth} idle={idle} vibe={vibe} />
      </Suspense>
      <OrbitControls enablePan={false} enableZoom autoRotate={idle} autoRotateSpeed={0.55} minDistance={1.6} maxDistance={8} />
    </>
  );
}

/** Normalizes the GLB to a consistent on-screen size + centers it. */
function FittedBrain({ warmth, idle, vibe }: { warmth: number; idle: boolean; vibe: Vibe }) {
  const ref = useRef<THREE.Group>(null);
  const [fit, setFit] = useState<{ s: number; x: number; y: number; z: number } | null>(null);
  const { scene } = useGLTF("/models/brain.glb");
  useEffect(() => {
    const box = new THREE.Box3().setFromObject(scene.clone(true));
    const size = box.getSize(new THREE.Vector3());
    const ctr = box.getCenter(new THREE.Vector3());
    const s = 2.4 / (Math.max(size.x, size.y, size.z) || 1);
    setFit({ s, x: -ctr.x * s, y: -ctr.y * s, z: -ctr.z * s });
  }, [scene]);
  if (!fit) return null;
  return (
    <group ref={ref} scale={fit.s} position={[fit.x, fit.y, fit.z]}>
      <BrainMesh warmth={warmth} idle={idle} vibe={vibe} />
    </group>
  );
}

export default function Brain3D({
  activations,
  idle = false,
  height = 320,
  defaultVibe = "fmri",
}: {
  activations?: NetMap;
  idle?: boolean;
  height?: number;
  defaultVibe?: Vibe;
}) {
  const [vibe, setVibe] = useState<Vibe>(defaultVibe);
  const [grabbing, setGrabbing] = useState(false);

  const warmth = useMemo(() => {
    const vals = NETWORKS.map((k) => activations?.[k]).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    return vals.length ? clamp01(vals.map(z01).reduce((a, b) => a + b, 0) / vals.length) : 0.55;
  }, [activations]);

  return (
    // Un-boxed: transparent canvas, no card/border — the brain floats on the page.
    <div
      className="relative w-full"
      style={{ height, cursor: grabbing ? "grabbing" : "grab" }}
      onPointerDown={() => setGrabbing(true)}
      onPointerUp={() => setGrabbing(false)}
      onPointerLeave={() => setGrabbing(false)}
    >
      <Canvas camera={{ position: [0, 0.2, 3.4], fov: 42 }} dpr={[1, 2]} gl={{ alpha: true }} style={{ background: "transparent" }}>
        <Scene warmth={warmth} idle={idle} vibe={vibe} />
      </Canvas>

      {/* Vibe selector — the creator picks their look. */}
      <div className="absolute right-2 top-2 flex gap-1 rounded-full border border-[var(--input-border)] bg-[var(--surface)] p-0.5 shadow-sm" onPointerDown={(e) => e.stopPropagation()}>
        {(Object.keys(VIBES) as Vibe[]).map((v) => (
          <button
            key={v}
            onClick={() => setVibe(v)}
            className={`rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors ${vibe === v ? "bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)]" : "text-[var(--glass-text-muted)] hover:text-[var(--foreground)]"}`}
          >
            {VIBES[v].label}
          </button>
        ))}
      </div>

      <div className="pointer-events-none absolute bottom-1 left-0 right-0 text-center">
        <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-[var(--glass-text-dim)]">
          {idle ? "Brain-response engine · drag to rotate" : "Neural activation · drag to rotate"}
        </p>
      </div>
    </div>
  );
}

useGLTF.preload("/models/brain.glb");
