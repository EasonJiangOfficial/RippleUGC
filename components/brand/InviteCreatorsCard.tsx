"use client";

/**
 * Brand "Invite Creators" card — a collapsible wrapper around the shared
 * `InviteCodeBlock` (components/org), plus the email-invite modal. The code /
 * link / copy / regenerate half used to be duplicated verbatim in
 * `components/community/CommunityInviteCard` (map §3A #6); it now lives in one
 * place and this file keeps only what is genuinely brand-specific: the
 * accordion and `InviteCreatorModal`.
 */
import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Mail, ChevronDown } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { InviteCodeBlock } from "@/components/org/InviteCodeBlock";
import { InviteCreatorModal } from "@/components/brand/InviteCreatorModal";

interface InviteCreatorsCardProps {
  inviteCode: string | null;
  onCodeRegenerated: (newCode: string) => void;
  onInvited?: () => void;
}

export const InviteCreatorsCard = ({
  inviteCode,
  onCodeRegenerated,
  onInvited,
}: InviteCreatorsCardProps) => {
  const [inviteOpen, setInviteOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);

  return (
    <>
      <GlassCard>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex w-full items-center gap-3 text-left"
          aria-expanded={expanded}
        >
          <Mail
            aria-hidden
            className="h-4 w-4 shrink-0 text-themed-muted"
          />
          <h2 className="flex-1 text-heading-3 text-themed">Invite Creators</h2>
          <ChevronDown
            className={`h-4 w-4 text-themed-dim transition-transform duration-state ease-state ${
              expanded ? "rotate-180" : ""
            }`}
          />
        </button>

        <AnimatePresence initial={false}>
          {expanded && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden"
            >
              <div className="mt-4 space-y-4 border-t border-themed pt-4">
                <InviteCodeBlock
                  code={inviteCode}
                  regenerateEndpoint="/api/brand/campaign/regenerate-code"
                  onRegenerated={onCodeRegenerated}
                  hint="Regenerating will invalidate the current code. Creators with the old code won't be able to join."
                />

                <div>
                  <Button
                    variant="secondary"
                    onClick={() => setInviteOpen(true)}
                  >
                    <Mail size={16} className="mr-1.5" />
                    Invite by email
                  </Button>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </GlassCard>

      <InviteCreatorModal
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        onInvited={onInvited}
      />
    </>
  );
};
