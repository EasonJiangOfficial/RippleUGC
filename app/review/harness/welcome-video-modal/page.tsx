"use client";

import { notFound } from "next/navigation";
import { WelcomeVideoModal } from "@/components/creator/WelcomeVideoModal";

/**
 * Visual-verification harness for the first-visit welcome video popup.
 * The real `WelcomeVideoModal` over a local landing clip, `seen={false}` so it
 * opens. Dev-only; fixture data, no fetch until a button is clicked.
 */
export default function WelcomeVideoModalHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <WelcomeVideoModal
      seen={false}
      video={{
        lessonId: "harness",
        title: "Welcome to Ripple",
        videoUrl: "/landing/interludes/posting.mp4",
        durationSec: 167,
      }}
    />
  );
}
