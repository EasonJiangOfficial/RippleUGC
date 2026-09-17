"use client";

import { useCallback, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { WelcomeVideoPlayer } from "./WelcomeVideoPlayer";
import type { CreatorWelcomeVideo } from "@/lib/creator/onboarding-roadmap-shared";

/**
 * THE FIRST THING A CREATOR SEES, ONCE.
 *
 * Owner, 2026-09-16: *"when they get into ripple for the first time, there
 * should be a popup that has this video of course they can exit out of it, but
 * have that be the first thing they see"*.
 *
 * WHAT "ONCE" MEANS: `User.welcomeVideoSeenAt`, stamped by
 * `PATCH /api/user/profile {welcomeVideoSeen:true}` when the popup is CLOSED.
 * A column and not localStorage, because "the first time" is about the person,
 * not the browser — a creator who signs in on their phone next has already
 * been welcomed.
 *
 * ⛳ THE CLOSE IS OPTIMISTIC. It hides on the click and PATCHes afterwards
 * without awaiting, because the owner's requirement is that a creator can get
 * out of it. `closedHere` keeps it shut for the rest of this page's life even
 * if that PATCH fails, so a network blip can cost a re-show on the NEXT visit
 * but never a popup that will not close.
 */
export function WelcomeVideoModal({
  video,
  seen,
}: {
  video: CreatorWelcomeVideo | null | undefined;
  /** `display.welcomeVideoSeen`. Absent reads as seen — a fixture never pops. */
  seen: boolean | undefined;
}) {
  const [closedHere, setClosedHere] = useState(false);

  const close = useCallback(() => {
    setClosedHere(true);
    void fetch("/api/user/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ welcomeVideoSeen: true }),
    }).catch(() => {
      // Deliberately silent: the video is a welcome, not a task. The worst
      // outcome of a failure is seeing it again next visit.
    });
  }, []);

  // Unmount the whole overlay on close. Leaving <Modal isOpen={false}> up
  // keeps AnimatePresence's exit tree in the document, which is a fade the
  // owner did not ask for — "of course they can exit out of it" is instant.
  if (!video || seen !== false || closedHere) return null;

  return (
    <Modal isOpen onClose={close} title="Welcome to Ripple" size="4xl">
      <div data-testid="welcome-video-modal" className="space-y-3">
        <WelcomeVideoPlayer video={video} />
        <p className="text-body-sm text-themed-muted">
            A walkthrough of the whole product. Close it whenever you like. It stays at
            the top of your onboarding page.
        </p>
      </div>
    </Modal>
  );
}
