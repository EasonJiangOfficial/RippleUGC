"use client";

/**
 * The finale droplet: a hand-written glass-sphere shader on a fullscreen
 * quad (see glassDropletFragment). No transmission material, no environment,
 * no lights: the fragment shader analytically refracts a field of thin
 * expanding rings through the sphere, so the body reads as near-ink glass,
 * the rings bend hard at the rim, a bright fresnel edge separates the
 * silhouette and one crisp specular point catches the key light.
 * Deterministic on any renderer and far cheaper than transmission.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { glassDropletVertex, glassDropletFragment } from "./shaders";

/** Shader clock starts here so the static (reduced-motion) frame shows the
 * rings mid-expansion instead of at a degenerate phase. */
const TIME_OFFSET = 40;

interface DropletCanvasProps {
  /** When false the frameloop idles (section scrolled away). */
  active: boolean;
  /** Reduced motion: render exactly one still frame and stop. */
  still: boolean;
  /** Fired once the GL context is live, so the CSS shell can fade out. */
  onReady?: () => void;
}

function GlassSphere({ still }: { still: boolean }) {
  // Initial values only: three r166+ clones the uniforms prop at material
  // construction, so all live updates must go through matRef (see
  // HeroCanvas for the full story - this froze both shaders until pass 3).
  const initialUniforms = useMemo(
    () => ({ uTime: { value: TIME_OFFSET }, uAspect: { value: 1 } }),
    [],
  );
  const matRef = useRef<THREE.ShaderMaterial>(null);
  const size = useThree((s) => s.size);
  const lastNow = useRef<number | null>(null);
  useEffect(() => {
    const u = matRef.current?.uniforms;
    if (u) u.uAspect.value = size.width / Math.max(size.height, 1);
  }, [size]);
  useFrame(() => {
    // Wall-time deltas, not state.clock: R3F zeroes its clock on frameloop
    // prop switches (active/still gates), which would freeze the rings.
    const now = performance.now() / 1000;
    const dt = lastNow.current === null ? 0 : now - lastNow.current;
    lastNow.current = now;
    const u = matRef.current?.uniforms;
    if (u && !still) u.uTime.value += Math.min(dt, 0.1);
  });
  return (
    <mesh frustumCulled={false}>
      <planeGeometry args={[2, 2]} />
      <shaderMaterial
        ref={matRef}
        vertexShader={glassDropletVertex}
        fragmentShader={glassDropletFragment}
        uniforms={initialUniforms}
      />
    </mesh>
  );
}

export default function DropletCanvas({ active, still, onReady }: DropletCanvasProps) {
  const [ready, setReady] = useState(false);
  return (
    <div
      className="h-full w-full transition-opacity duration-700"
      style={{ opacity: ready ? 1 : 0 }}
    >
      <Canvas
        frameloop={still ? "demand" : active ? "always" : "never"}
        dpr={[1, 2]}
        gl={{ antialias: true, alpha: false, powerPreference: "high-performance" }}
        onCreated={({ gl }) => {
          gl.setClearColor("#05070E");
          setReady(true);
          onReady?.();
        }}
      >
        <GlassSphere still={still} />
      </Canvas>
    </div>
  );
}
