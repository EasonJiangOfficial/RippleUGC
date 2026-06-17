"use client";
/* eslint-disable react/no-unknown-property -- react-three-fiber uses three.js
   props (intensity, position, args, …) on lowercase intrinsic elements. */

/**
 * Brain3D — a real, draggable 3D brain (three.js / react-three-fiber) with an
 * fMRI-style cool→warm heatmap painted onto the cortical surface from the 7
 * Sapient brain-network activations. Loads /models/brain.glb (MIT, see
 * brain.glb.LICENSE.txt); replaces the mesh material with a vertex-colored one
 * and blends each vertex from 7 spatial network "seeds" weighted by activation.
 *
 * Default-exported for `dynamic(() => import('./Brain3D'), { ssr: false })`
 * (r3f can't server-render). When given a per-second timeline it shows a
 * scrubber; with no data it animates an idle loop so the hero feels alive.
 */
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { OrbitControls, useGLTF } from "@react-three/drei";
import * as THREE from "three";

/** The 7 Sapient networks (API `raw` keys) → a spatial seed in normalized
 *  bounding-box space (x:left→right, y:bottom→top, z:back→front). Approximate
 *  functional placement; the point is spatial variation across the surface. */
const SEEDS: { key: string; pos: [number, number, number] }[] = [
  { key: "Visual", pos: [0.5, 0.35, 0.05] }, // occipital — back
  { key: "Dorsal Attention", pos: [0.5, 0.92, 0.5] }, // superior parietal — top
  { key: "Default Mode", pos: [0.5, 0.55, 0.55] }, // medial — center
  { key: "Frontoparietal", pos: [0.5, 0.78, 0.9] }, // prefrontal — front-top
  { key: "Limbic", pos: [0.5, 0.2, 0.55] }, // ventral — bottom-center
  { key: "Somatomotor", pos: [0.2, 0.85, 0.5] }, // motor strip — top side
  { key: "Ventral Attention", pos: [0.85, 0.5, 0.45] }, // insula — lateral
];

type NetMap = Record<string, number | null | undefined>;

/** z-score (~ -2..3) → 0..1 intensity. */
const z01 = (z: number): number => Math.max(0, Math.min(1, (z + 1.2) / 3.2));

/** Cool→warm colormap (blue → cyan → green → yellow → red), like an fMRI surface. */
function heat(t: number, c: THREE.Color): void {
  const x = Math.max(0, Math.min(1, t));
  // piecewise through 5 stops
  const stops: [number, number, number][] = [
    [0.15, 0.35, 0.85], // blue
    [0.1, 0.8, 0.85], // cyan
    [0.25, 0.8, 0.35], // green
    [0.95, 0.85, 0.2], // yellow
    [0.95, 0.25, 0.2], // red
  ];
  const seg = x * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(seg));
  const f = seg - i;
  const a = stops[i], b = stops[i + 1];
  c.setRGB(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f);
}

function BrainMesh({ activations, idle }: { activations: NetMap; idle: boolean }) {
  const { scene } = useGLTF("/models/brain.glb");
  // Clone so we don't mutate the cached gltf across mounts.
  const root = useMemo(() => scene.clone(true), [scene]);
  const phase = useRef(0);

  // Per-mesh: precompute each vertex's weight to the 7 seeds (once), attach a
  // color attribute, and swap in a vertex-colored material.
  const meshes = useMemo(() => {
    const out: { geom: THREE.BufferGeometry; weights: Float32Array[] }[] = [];
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !mesh.geometry?.attributes?.position) return;
      const geom = mesh.geometry;
      const pos = geom.attributes.position;
      const n = pos.count;
      // Bounding box for normalized seed placement.
      geom.computeBoundingBox();
      const bb = geom.boundingBox!;
      const size = new THREE.Vector3().subVectors(bb.max, bb.min);
      const sx = size.x || 1, sy = size.y || 1, sz = size.z || 1;
      const seedPts = SEEDS.map((s) => new THREE.Vector3(
        bb.min.x + s.pos[0] * sx,
        bb.min.y + s.pos[1] * sy,
        bb.min.z + s.pos[2] * sz,
      ));
      const sigma = Math.max(sx, sy, sz) * 0.42;
      const inv2s2 = 1 / (2 * sigma * sigma);
      // weights[seedIdx] = Float32Array(n) of gaussian falloff per vertex.
      const weights: Float32Array[] = SEEDS.map(() => new Float32Array(n));
      const v = new THREE.Vector3();
      for (let i = 0; i < n; i++) {
        v.set(pos.getX(i), pos.getY(i), pos.getZ(i));
        let sum = 0;
        const w: number[] = [];
        for (let s = 0; s < seedPts.length; s++) {
          const d2 = v.distanceToSquared(seedPts[s]);
          const wv = Math.exp(-d2 * inv2s2);
          w.push(wv);
          sum += wv;
        }
        for (let s = 0; s < seedPts.length; s++) weights[s][i] = sum > 0 ? w[s] / sum : 0;
      }
      geom.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      mesh.material = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.55,
        metalness: 0.05,
        emissive: new THREE.Color(0x0a0a18),
        emissiveIntensity: 0.4,
      });
      out.push({ geom, weights });
    });
    return out;
  }, [root]);

  // Recolor vertices from an activation vector (0..1 per seed).
  const recolor = useMemo(() => {
    const c = new THREE.Color();
    return (act: number[]) => {
      for (const { geom, weights } of meshes) {
        const col = geom.attributes.color as THREE.BufferAttribute;
        const arr = col.array as Float32Array;
        const n = col.count;
        for (let i = 0; i < n; i++) {
          let t = 0;
          for (let s = 0; s < weights.length; s++) t += weights[s][i] * act[s];
          heat(t, c);
          arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b;
        }
        col.needsUpdate = true;
      }
    };
  }, [meshes]);

  const targetAct = useMemo(
    () => SEEDS.map((s) => z01(typeof activations[s.key] === "number" ? (activations[s.key] as number) : 0)),
    [activations],
  );

  // Static activations → recolor once. Idle → gently breathe the map.
  useEffect(() => {
    if (!idle) recolor(targetAct);
  }, [idle, targetAct, recolor]);

  const acc = useRef(0);
  useFrame((_, dt) => {
    if (!idle) return;
    phase.current += dt * 0.5;
    acc.current += dt;
    if (acc.current < 0.08) return; // throttle the full-mesh recolor to ~12fps
    acc.current = 0;
    const p = phase.current;
    const act = SEEDS.map((_, s) => 0.5 + 0.5 * Math.sin(p + s * 0.9));
    recolor(act);
  });

  return <primitive object={root} />;
}

function Scene({ activations, idle }: { activations: NetMap; idle: boolean }) {
  return (
    <>
      <ambientLight intensity={0.7} />
      <directionalLight position={[3, 5, 4]} intensity={1.1} />
      <directionalLight position={[-4, -2, -3]} intensity={0.4} color="#6366f1" />
      <Suspense fallback={null}>
        <group scale={1.4} rotation={[0, 0, 0]}>
          <BrainMesh activations={activations} idle={idle} />
        </group>
      </Suspense>
      <OrbitControls
        enablePan={false}
        enableZoom
        autoRotate={idle}
        autoRotateSpeed={0.8}
        minDistance={1.5}
        maxDistance={8}
      />
    </>
  );
}

export default function Brain3D({
  activations,
  idle = false,
  height = 320,
}: {
  /** 7-network activation map (API `raw`). Omit for the idle hero loop. */
  activations?: NetMap;
  idle?: boolean;
  height?: number;
}) {
  const [grabbing, setGrabbing] = useState(false);
  return (
    <div
      className="relative w-full overflow-hidden rounded-2xl border border-white/[0.06]"
      style={{
        height,
        cursor: grabbing ? "grabbing" : "grab",
        background: "radial-gradient(120% 90% at 50% 25%, #15162b 0%, #0a0a12 55%, #060608 100%)",
      }}
      onPointerDown={() => setGrabbing(true)}
      onPointerUp={() => setGrabbing(false)}
      onPointerLeave={() => setGrabbing(false)}
    >
      <Canvas camera={{ position: [0, 0.3, 3.6], fov: 42 }} dpr={[1, 2]}>
        <Scene activations={activations ?? {}} idle={idle} />
      </Canvas>
      <div className="pointer-events-none absolute bottom-3 left-0 right-0 text-center">
        <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-white/35">
          {idle ? "Brain-response engine · drag to rotate" : "Neural activation · drag to rotate"}
        </p>
      </div>
    </div>
  );
}

useGLTF.preload("/models/brain.glb");
