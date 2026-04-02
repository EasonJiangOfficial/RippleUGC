"use client";

import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { GraduationCap, X } from "lucide-react";
import { completeTutorialWithCleanup } from "@/lib/tutorial-state";
import { useRouter } from "next/navigation";

interface TutorialBannerProps {
  onSkip?: () => void;
}

export function TutorialBanner({ onSkip }: TutorialBannerProps) {
  const [visible, setVisible] = useState(true);
  const [skipping, setSkipping] = useState(false);
  const router = useRouter();

  const handleSkip = async () => {
    setSkipping(true);
    await completeTutorialWithCleanup();
    setVisible(false);
    onSkip?.();
    router.refresh();
  };

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          initial={{ y: -48, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -48, opacity: 0 }}
          transition={{ duration: 0.3, ease: "easeOut" }}
          className="sticky top-0 z-[60] flex items-center justify-center gap-3 px-4 py-2.5 text-sm font-medium text-white"
          style={{
            background: "linear-gradient(135deg, #2563eb 0%, #7c3aed 50%, #06b6d4 100%)",
          }}
        >
          <GraduationCap className="h-4 w-4 shrink-0" />
          <span>
            <span className="font-semibold">Tutorial Mode</span> — All data is
            simulated. Explore freely!
          </span>

          <button
            onClick={handleSkip}
            disabled={skipping}
            className="ml-4 flex items-center gap-1.5 rounded-full bg-white/20 px-3 py-1 text-xs font-semibold text-white hover:bg-white/30 transition-colors disabled:opacity-50"
          >
            {skipping ? "Cleaning up..." : "Skip Tutorial"}
          </button>

          <button
            onClick={() => setVisible(false)}
            className="ml-1 p-1 rounded-full hover:bg-white/20 transition-colors"
            aria-label="Dismiss banner"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
