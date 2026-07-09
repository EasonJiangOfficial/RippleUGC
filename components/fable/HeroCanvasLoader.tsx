"use client";

/**
 * Client shim that lazy-loads the hero WebGL canvas with ssr:false so the
 * server-rendered hero copy paints first (LCP) and the water fades in
 * underneath it. The wrapper is absolutely positioned by the caller, so the
 * lazy mount causes zero layout shift.
 */

import dynamic from "next/dynamic";
import { CanvasBoundary } from "./CanvasBoundary";

const HeroCanvas = dynamic(() => import("./HeroCanvas"), {
  ssr: false,
  loading: () => null,
});

interface HeroCanvasLoaderProps {
  calm?: boolean;
  className?: string;
}

export function HeroCanvasLoader({ calm, className }: HeroCanvasLoaderProps) {
  return (
    <CanvasBoundary>
      <HeroCanvas calm={calm} className={className} />
    </CanvasBoundary>
  );
}
