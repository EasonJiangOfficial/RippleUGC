"use client";

import { useEffect, useCallback, useRef } from "react";
import { useRouter, usePathname } from "next/navigation";
import { driver, type Driver } from "driver.js";
import "driver.js/dist/driver.css";
import "@/app/tutorial.css";
import type { DriveStep } from "driver.js";

import { tutorialStepsByPhase } from "@/lib/tutorial-config";
import {
  isTutorialActive,
  getCurrentPhaseIndex,
  getCurrentPhase,
  advancePhase,
  completeTutorialWithCleanup,
  getTutorialCampaignId,
  PHASE_ORDER,
  PHASE_ROUTES,
  PHASE_LABELS,
  TOTAL_PHASES,
  type TutorialPhase,
} from "@/lib/tutorial-state";

// ─── Single-page tutorial (backward-compatible) ────────────────────────────

interface SinglePageProps {
  mode: "single";
  steps: DriveStep[];
  storageKey: string;
  autoStart?: boolean;
  forceStart?: boolean;
}

// ─── Multi-page tutorial ───────────────────────────────────────────────────

interface MultiPageProps {
  mode: "multi";
}

type TutorialOverlayProps = SinglePageProps | MultiPageProps;

export function TutorialOverlay(props: TutorialOverlayProps) {
  if (props.mode === "single") {
    return <SinglePageTutorial {...props} />;
  }
  return <MultiPageTutorial />;
}

// ─── Single-page (legacy) ──────────────────────────────────────────────────

function SinglePageTutorial({
  steps,
  storageKey,
  autoStart = true,
  forceStart = false,
}: SinglePageProps) {
  const startTour = useCallback(() => {
    const driverObj = driver({
      showProgress: true,
      animate: true,
      overlayColor: "rgba(0, 0, 0, 0.75)",
      stagePadding: 8,
      stageRadius: 12,
      popoverClass: "tutorial-popover",
      steps,
      onDestroyStarted: () => {
        localStorage.setItem(storageKey, "true");
        driverObj.destroy();
      },
    });
    driverObj.drive();
  }, [steps, storageKey]);

  useEffect(() => {
    if (forceStart) {
      const timer = setTimeout(startTour, 500);
      return () => clearTimeout(timer);
    }
    if (autoStart) {
      const completed = localStorage.getItem(storageKey);
      if (!completed) {
        const timer = setTimeout(startTour, 1000);
        return () => clearTimeout(timer);
      }
    }
  }, [autoStart, forceStart, startTour, storageKey]);

  return null;
}

// ─── Resolve dynamic route for campaign-detail phase ───────────────────────

function resolvePhaseRoute(phase: TutorialPhase): string {
  if (phase === "campaign-detail") {
    const campaignId = getTutorialCampaignId();
    if (campaignId) {
      return `/campaigns/${campaignId}`;
    }
    // Fallback: skip to campaigns list
    return "/campaigns";
  }
  return PHASE_ROUTES[phase];
}

// ─── Check if current pathname matches expected route ──────────────────────

function pathMatchesRoute(pathname: string, phase: TutorialPhase): boolean {
  const expected = resolvePhaseRoute(phase);
  if (phase === "campaign-detail") {
    // Match /campaigns/[any-id]
    return /^\/campaigns\/[^/]+$/.test(pathname);
  }
  return pathname.startsWith(expected);
}

// ─── Multi-page tutorial ───────────────────────────────────────────────────

function MultiPageTutorial() {
  const router = useRouter();
  const pathname = usePathname();
  const driverRef = useRef<Driver | null>(null);
  const isNavigatingRef = useRef(false);

  const runPhase = useCallback(() => {
    if (!isTutorialActive()) return;

    const phase = getCurrentPhase();
    const phaseIndex = getCurrentPhaseIndex();

    // If we're not on the right page, navigate there
    if (!pathMatchesRoute(pathname, phase)) {
      isNavigatingRef.current = true;
      const targetRoute = resolvePhaseRoute(phase);
      router.push(targetRoute);
      return;
    }

    isNavigatingRef.current = false;
    const steps = tutorialStepsByPhase[phase];
    if (!steps || steps.length === 0) return;

    // Convert to driver.js steps with phase progress in title
    const phaseLabel = PHASE_LABELS[phase];
    const driverSteps: DriveStep[] = steps.map((step) => ({
      ...step,
      popover: {
        ...step.popover,
        title: step.popover?.title ?? "",
        description: `<div style="margin-bottom:8px">${step.popover?.description ?? ""}</div><div style="display:flex;align-items:center;gap:8px;margin-top:12px;padding-top:8px;border-top:1px solid rgba(255,255,255,0.1)"><div style="flex:1;height:4px;border-radius:2px;background:rgba(255,255,255,0.1);overflow:hidden"><div style="height:100%;border-radius:2px;background:linear-gradient(to right,#2563eb,#06b6d4);width:${((phaseIndex + 1) / TOTAL_PHASES) * 100}%"></div></div><span style="font-size:11px;color:rgba(255,255,255,0.4);white-space:nowrap">Phase ${phaseIndex + 1}/${TOTAL_PHASES}: ${phaseLabel}</span></div>`,
      },
    }));

    // Destroy any existing driver instance
    if (driverRef.current) {
      try { driverRef.current.destroy(); } catch { /* noop */ }
    }

    const isLastPhase = phaseIndex === TOTAL_PHASES - 1;

    const driverObj = driver({
      showProgress: true,
      animate: true,
      overlayColor: "rgba(0, 0, 0, 0.75)",
      stagePadding: 8,
      stageRadius: 12,
      popoverClass: "tutorial-popover tutorial-popover-multi",
      showButtons: ["next", "previous", "close"],
      nextBtnText: "Next",
      prevBtnText: "Back",
      doneBtnText: isLastPhase ? "Finish Tour ✨" : "Next Section →",
      progressText: "{{current}} / {{total}}",
      steps: driverSteps,
      onNextClick: () => {
        if (driverObj.isLastStep()) {
          const nextPhase = advancePhase();
          driverObj.destroy();
          if (nextPhase) {
            const nextRoute = resolvePhaseRoute(nextPhase);
            isNavigatingRef.current = true;
            router.push(nextRoute);
          } else {
            // Tutorial complete — clean up demo data
            completeTutorialWithCleanup();
          }
        } else {
          driverObj.moveNext();
        }
      },
      onPrevClick: () => {
        driverObj.movePrevious();
      },
      onDestroyStarted: () => {
        // User clicked X — skip tutorial and clean up demo data
        driverObj.destroy();
        completeTutorialWithCleanup();
      },
    });

    driverRef.current = driverObj;
    driverObj.drive();
  }, [pathname, router]);

  // Run phase whenever pathname changes (after navigation)
  useEffect(() => {
    if (!isTutorialActive()) return;

    // Small delay to ensure DOM elements are rendered
    const timer = setTimeout(runPhase, 600);
    return () => clearTimeout(timer);
  }, [pathname, runPhase]);

  return null;
}
