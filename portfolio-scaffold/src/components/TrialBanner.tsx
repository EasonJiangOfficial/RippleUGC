/**
 * TrialBanner — React island powering TrialCountdownBanner.astro.
 *
 * Reads the trial-end ISO date baked in at build time and shows a live
 * countdown ("Preview ends in 2d 4h 11m"). Auto-hides entirely when:
 *   - `isPaid` is true, OR
 *   - `trialEndsAt` is null, OR
 *   - the trial deadline has already passed.
 *
 * SKILL CONTRACT: fixed props sourced from `brief.trial`. Do not edit this
 * file — only the surrounding Astro wrapper's copy is customizable.
 */
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";

interface TrialBannerProps {
  /** ISO 8601 string from `brief.trial.trialEndsAt`, or null. */
  trialEndsAt: string | null;
  /** `brief.trial.isPaid`. */
  isPaid: boolean;
  /** Where the "Keep this site" button points (the RippleUGC status page). */
  upgradeUrl?: string;
}

interface Remaining {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  expired: boolean;
}

function remainingFrom(deadline: number): Remaining {
  const diff = deadline - Date.now();
  if (diff <= 0) {
    return { days: 0, hours: 0, minutes: 0, seconds: 0, expired: true };
  }
  return {
    days: Math.floor(diff / 86_400_000),
    hours: Math.floor((diff % 86_400_000) / 3_600_000),
    minutes: Math.floor((diff % 3_600_000) / 60_000),
    seconds: Math.floor((diff % 60_000) / 1000),
    expired: false,
  };
}

export default function TrialBanner({
  trialEndsAt,
  isPaid,
  upgradeUrl = "https://rippleugc.com/portfolio-maker",
}: TrialBannerProps) {
  const deadline = trialEndsAt ? new Date(trialEndsAt).getTime() : NaN;
  const shouldRender = !isPaid && !Number.isNaN(deadline);

  const [remaining, setRemaining] = useState<Remaining | null>(
    shouldRender ? remainingFrom(deadline) : null,
  );

  useEffect(() => {
    if (!shouldRender) return;
    const tick = () => setRemaining(remainingFrom(deadline));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [shouldRender, deadline]);

  // Paid, no trial, or expired → render nothing.
  if (!shouldRender || !remaining || remaining.expired) return null;

  const { days, hours, minutes } = remaining;

  return (
    <AnimatePresence>
      <motion.div
        initial={{ y: -48, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: -48, opacity: 0 }}
        transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
        className="sticky top-0 z-50 w-full bg-primary text-primary-fg"
        role="status"
      >
        <div className="container-page flex flex-wrap items-center justify-center gap-x-3 gap-y-1 py-2 text-sm">
          <span className="font-semibold">Free preview</span>
          <span aria-hidden="true">·</span>
          <span>
            Ends in{" "}
            <strong className="tabular-nums">
              {days}d {hours}h {minutes}m
            </strong>
          </span>
          <a
            href={upgradeUrl}
            className="ml-1 rounded-badge bg-primary-fg/15 px-3 py-1 font-semibold underline-offset-2 transition hover:bg-primary-fg/25"
          >
            Keep this site live
          </a>
        </div>
      </motion.div>
    </AnimatePresence>
  );
}
