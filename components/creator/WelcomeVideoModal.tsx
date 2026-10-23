"use client";

import { useCallback, useState } from "react";
import { X } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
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
 *
 * TWO WAYS OUT (owner, 2026-09-27, reference layout: full-bleed video, title,
 * one primary button, one text button):
 *  - "Got it", the X, Escape and the backdrop all DISMISS: close + stamp seen.
 *  - "Watch later" closes for this page only and stamps nothing, so the popup
 *    comes back on the next visit. There is no snooze column; not stamping IS
 *    the snooze. The same video stays on the onboarding page either way.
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

  const later = useCallback(() => setClosedHere(true), []);

  // Unmount the whole overlay on close. Leaving <Modal isOpen={false}> up
  // keeps AnimatePresence's exit tree in the document, which is a fade the
  // owner did not ask for — "of course they can exit out of it" is instant.
  if (!video || seen !== false || closedHere) return null;

  return (
    <Modal isOpen onClose={close} size="xl" bare labelledBy="welcome-video-title">
      <div data-testid="welcome-video-modal">
        <div className="relative">
          <WelcomeVideoPlayer
            video={video}
            className="block aspect-video rounded-none border-0 bg-[var(--surface-secondary)]"
          />
          <button
            type="button"
            onClick={close}
            aria-label="Close"
            className="overlay-shadow absolute right-3 top-3 flex h-11 w-11 items-center justify-center rounded-control bg-[var(--glass-bg)] text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X size={20} />
          </button>
        </div>
        <div className="px-6 pb-4 pt-6">
          <h2 id="welcome-video-title" className="text-2xl font-semibold tracking-tight text-themed">
            Welcome to Ripple
          </h2>
          <p className="mt-1 text-body text-themed-muted">
            A quick tour of the whole product. It stays on your onboarding page.
          </p>
          <div className="mt-6 flex flex-col gap-2">
            <Button size="lg" className="w-full" onClick={close} allowDuringImpersonation>
              Got it
            </Button>
            <Button
              variant="ghost"
              size="lg"
              className="w-full text-themed"
              onClick={later}
              allowDuringImpersonation
            >
              Watch later
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
