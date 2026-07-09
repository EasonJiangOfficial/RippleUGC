"use client";

/**
 * The hero "liquid aurora": an R3F water plane driven by the ripple shader.
 * The visitor's cursor is the stone - pointer moves push small ripples,
 * clicks push big ones, all through a fixed ring buffer of uniforms.
 *
 * Scroll-out: as the hero leaves the viewport, the water darkens (uFade)
 * and the camera cranes up and tips down, so hero -> grind is a composed
 * exit, not a cut. Driven by useScroll progress read inside useFrame.
 *
 * Perf contract: DPR clamped to 1.5, frameloop pauses off-screen via
 * useInView, prefers-reduced-motion renders exactly one still frame.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import {
  useInView,
  useReducedMotion,
  useScroll,
  type MotionValue,
} from "framer-motion";
import { MAX_RIPPLES, rippleVertex, rippleFragment } from "./shaders";

const PLANE_W = 64;
const PLANE_H = 36;
/** Shader clock starts here so the ambient fbm is already developed. */
const TIME_OFFSET = 14;

interface HeroCanvasProps {
  /** Guide-page mode: non-interactive, gentler ambient swell. */
  calm?: boolean;
  className?: string;
}

function CameraRig() {
  const camera = useThree((s) => s.camera);
  useEffect(() => {
    camera.position.set(0, 3.2, 9);
    camera.lookAt(0, 0.3, -7);
  }, [camera]);
  return null;
}

function RippleField({
  calm,
  still,
  exit,
}: {
  calm: boolean;
  still: boolean;
  /** Hero scroll-out progress (0 pinned, 1 fully scrolled away). */
  exit?: MotionValue<number>;
}) {
  // Initial uniform values only. three r166+ CLONES the uniforms prop when
  // the material is constructed (Material.setValues -> UniformsUtils.clone),
  // so mutating THIS object after mount reaches nothing: every live update
  // must go through matRef.current.uniforms (the material's own clone).
  // That clone silently froze uTime (dead water, invisible pointer ripples)
  // until pass 3 caught it.
  const initialUniforms = useMemo(
    () => ({
      uTime: { value: TIME_OFFSET },
      uAmbient: { value: calm ? 0.65 : 1.0 },
      uFade: { value: 0 },
      uRipples: {
        value: Array.from(
          { length: MAX_RIPPLES },
          () => new THREE.Vector4(0, 0, -50, 0),
        ),
      },
    }),
    // Stable across renders; calm never changes after mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const matRef = useRef<THREE.ShaderMaterial>(null);
  const ringIndex = useRef(0);
  const lastMove = useRef(0);
  const lastNow = useRef<number | null>(null);
  const [segments] = useState<[number, number]>(() =>
    typeof window !== "undefined" && window.innerWidth < 768
      ? [130, 76]
      : [230, 132],
  );

  useFrame((state) => {
    const u = matRef.current?.uniforms;
    if (!u) return;
    // Advance uTime from wall time between rendered frames, NOT from
    // state.clock: R3F stops + zeroes its clock on frameloop prop switches
    // ("never" -> "always" when the in-view gate flips after mount). Wall
    // time survives that, still pauses with the frameloop off-screen, and
    // the clamp absorbs tab-switch gaps.
    const now = performance.now() / 1000;
    const dt = lastNow.current === null ? 0 : now - lastNow.current;
    lastNow.current = now;
    u.uTime.value += Math.min(dt, 0.1);
    if (exit) {
      const p = Math.min(Math.max(exit.get(), 0), 1);
      u.uFade.value = p * 0.85;
      // Subtle tilt: the camera cranes up and tips down as the hero leaves.
      state.camera.position.y = 3.2 + p * 1.9;
      state.camera.lookAt(0, 0.3 - p * 1.2, -7);
    }
  });

  function pushRipple(uv: THREE.Vector2, amp: number) {
    const u = matRef.current?.uniforms;
    if (!u) return;
    const x = (uv.x - 0.5) * PLANE_W;
    const y = (uv.y - 0.5) * PLANE_H;
    (u.uRipples.value as THREE.Vector4[])[ringIndex.current].set(
      x,
      y,
      u.uTime.value as number,
      amp,
    );
    ringIndex.current = (ringIndex.current + 1) % MAX_RIPPLES;
  }

  function onPointerMove(e: ThreeEvent<PointerEvent>) {
    if (calm || still || !e.uv) return;
    const now = performance.now();
    if (now - lastMove.current < 60) return;
    lastMove.current = now;
    pushRipple(e.uv, 0.1);
  }

  function onPointerDown(e: ThreeEvent<PointerEvent>) {
    if (calm || still || !e.uv) return;
    pushRipple(e.uv, 0.32);
  }

  return (
    <mesh
      rotation={[-Math.PI / 2, 0, 0]}
      position={[0, 0, -6]}
      onPointerMove={onPointerMove}
      onPointerDown={onPointerDown}
    >
      <planeGeometry args={[PLANE_W, PLANE_H, segments[0], segments[1]]} />
      <shaderMaterial
        ref={matRef}
        vertexShader={rippleVertex}
        fragmentShader={rippleFragment}
        uniforms={initialUniforms}
      />
    </mesh>
  );
}

export default function HeroCanvas({ calm = false, className }: HeroCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const inView = useInView(wrapRef, { margin: "200px 0px 200px 0px" });
  const reduced = useReducedMotion() ?? false;
  const [ready, setReady] = useState(false);
  // The wrapper fills the hero section, so its own scroll-out progress IS
  // the section's: 0 while pinned at the top, 1 once fully scrolled past.
  const { scrollYProgress } = useScroll({
    target: wrapRef,
    offset: ["start start", "end start"],
  });
  const exit = calm || reduced ? undefined : scrollYProgress;

  // Reduced motion: "demand" renders the mount frame once, then stops.
  const frameloop = reduced ? "demand" : inView ? "always" : "never";

  return (
    <div
      ref={wrapRef}
      className={`${className ?? ""} ${calm ? "fable-calm-canvas pointer-events-none" : ""}`}
      role="img"
      aria-label={
        calm
          ? "A still, dark water surface with faint iridescent light"
          : "A dark water surface with iridescent ripples that follow your cursor"
      }
    >
      <div
        aria-hidden="true"
        className="h-full w-full transition-opacity duration-1000"
        style={{ opacity: ready ? 1 : 0 }}
      >
        <Canvas
          frameloop={frameloop}
          dpr={[1, 1.5]}
          camera={{ fov: 45, near: 0.1, far: 120, position: [0, 3.2, 9] }}
          gl={{ antialias: true, alpha: false, powerPreference: "high-performance" }}
          onCreated={({ gl }) => {
            gl.setClearColor("#05070E");
            setReady(true);
          }}
        >
          <CameraRig />
          <RippleField calm={calm} still={reduced} exit={exit} />
        </Canvas>
      </div>
    </div>
  );
}
