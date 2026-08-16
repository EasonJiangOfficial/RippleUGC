import { notFound } from "next/navigation";
import { CreatorRoadmapPageBody } from "@/components/creator/CreatorRoadmapPageBody";
import { creatorRoadmapHomeFixtures } from "@/e2e/visual/fixtures/creator-roadmap-home";

/**
 * Visual-verification harness — the creator roadmap's permanent home
 * (#creator-roadmap-home, 2026-08-15).
 *
 * Renders the REAL page body (`CreatorRoadmapPageBody`, which app/roadmap
 * /page.tsx also renders) fed by e2e/visual/fixtures/creator-roadmap-home.ts.
 * `?state=outstanding|complete` — `complete` is the state that used to render
 * nothing at all, and is the reason this page exists.
 *
 * A harness rather than the real route because /roadmap resolves a session and
 * reads the database, and `.env.local` here points at PRODUCTION.
 *
 * Gated out of production builds.
 */
export default async function CreatorRoadmapHomeHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const state = (await searchParams).state === "complete" ? "complete" : "outstanding";

  return <CreatorRoadmapPageBody roadmap={creatorRoadmapHomeFixtures[state]} />;
}
