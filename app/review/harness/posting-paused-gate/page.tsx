"use client";

import { notFound } from "next/navigation";
import { PostingPausedGateStates } from "@/e2e/visual/harness-components/PostingPausedGateStates";

/**
 * Visual-verification harness — the client-side posting gate.
 *
 * Renders the paused and live states side by side so the contrast of a
 * disabled publish control, and the untouched look of the planning controls
 * beside it, can be judged in one capture. See `e2e/visual/README.md`.
 *
 * Dev-only (`next dev`): every deployed build runs with NODE_ENV=production
 * and this route 404s there.
 */
export default function PostingPausedGateHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <PostingPausedGateStates />;
}
