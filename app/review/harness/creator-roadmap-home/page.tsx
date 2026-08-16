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

export default function CreatorRoadmapHomeHarnessPage() {
  return <CreatorRoadmapPageBody roadmap={done} />;
}
