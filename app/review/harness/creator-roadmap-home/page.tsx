import { notFound } from "next/navigation";

import { CreatorRoadmapPageBody } from "@/components/creator/CreatorRoadmapPageBody";
import {
  defaultCreatorNavRules,
  type CreatorOnboardingRoadmap,
} from "@/lib/creator/onboarding-roadmap-shared";

const done: CreatorOnboardingRoadmap = {
  steps: [
    { id: "campaign", title: "Set up your campaign", description: "d", href: "/campaigns", completed: true, skipped: false },
    { id: "accounts", title: "Connect your accounts", description: "d", href: "/posts/create?accounts=1", completed: true, skipped: false },
    { id: "publish", title: "Publish your first video", description: "d", href: "/posts/create?tab=new", completed: true, skipped: false },
  ],
  trail: [
    { status: "done", completed: true },
    { status: "done", completed: true },
    { status: "done", completed: true },
  ],
  done: 3,
  total: 3,
  pct: 100,
  nextStep: null,
  focusMode: false,
  requiresDrive: false,
  driveLinked: false,
  effectivePlan: "PRO",
  navRules: defaultCreatorNavRules(),
};

const SAMPLE_MEDIA = {
  lessonId: "lesson-connect-accounts",
  title: "How to connect Instagram and TikTok",
  videoUrl: "/next.svg",
  durationSec: 154,
  pdfUrl: "/next.svg",
  textContent:
    "Connect Instagram first. TikTok's approval can take a day, and you can keep planning while you wait.",
  links: [
    { label: "Instagram: professional account setup", url: "https://help.instagram.com" },
  ],
  resources: [
    {
      id: "res-checklist",
      kind: "PDF" as const,
      title: "Account connection checklist",
      url: null,
      downloadUrl: "/next.svg",
    },
  ],
};

const withMaterial: CreatorOnboardingRoadmap = {
  ...done,
  steps: done.steps.map((s) =>
    s.id === "accounts" ? { ...s, media: SAMPLE_MEDIA } : s,
  ),
};

/**
 * Visual-verification harness. Gated out of production builds like every
 * sibling under `/review/harness/*` — this route only renders under
 * `next dev`. `/review` is classified PUBLIC (lib/route-classification.ts)
 * and middleware.ts does not gate it, so this line is the only thing between
 * an anonymous production visitor and the harness. `__tests__/
 * review-harness-production-kill-switch.test.ts` asserts every harness page
 * is covered.
 */
export default async function CreatorRoadmapHomeHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const state = (await searchParams).state === "material" ? "material" : "complete";
  return (
    <CreatorRoadmapPageBody roadmap={state === "material" ? withMaterial : done} />
  );
}
