"use client";

import { notFound } from "next/navigation";
import { SidebarCreditsStates } from "@/e2e/visual/harness-components/SidebarCreditsStates";

/**
 * Visual-verification harness — the creator rail's credit block. See
 * `e2e/visual/README.md`. Dev only: `next build` sets NODE_ENV=production, so
 * this route 404s on every deploy.
 */
export default function SidebarCreditsHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <SidebarCreditsStates />;
}
