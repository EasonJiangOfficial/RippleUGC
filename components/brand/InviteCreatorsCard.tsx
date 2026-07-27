"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Mail, Copy, Check, RefreshCw, ChevronDown } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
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
  const toast = useToast();
  const [codeCopied, setCodeCopied] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const inviteLink =
    typeof window !== "undefined" && inviteCode
      ? `${window.location.origin}/invite/${inviteCode}`
      : "";

  const copyCode = async () => {
    if (!inviteCode) return;
    await navigator.clipboard.writeText(inviteCode);
    setCodeCopied(true);
    setTimeout(() => setCodeCopied(false), 1500);
  };

  const regenerateCode = async () => {
    if (
      !confirm(
        "Regenerate the invite code? Anyone with the old code won't be able to join."
      )
    )
      return;
    setRegenerating(true);
    try {
      const res = await fetch("/api/brand/campaign/regenerate-code", {
        method: "POST",
      });
      if (!res.ok) throw new Error("Failed");
      const data = await res.json();
      onCodeRegenerated(data.inviteCode);
      toast.success("Invite code regenerated");
    } catch {
      toast.error("Failed to regenerate code");
    } finally {
      setRegenerating(false);
    }
  };

  return (
    <>
      <GlassCard>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-3 w-full text-left"
          aria-expanded={expanded}
        >
          <span
            aria-hidden
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
            style={{
              background: "color-mix(in srgb, var(--chart-views) 14%, transparent)",
              color: "var(--chart-views)",
            }}
          >
            <Mail className="h-[18px] w-[18px]" />
          </span>
          <h2 className="text-[15px] font-semibold tracking-tight text-themed flex-1">
            Invite Creators
          </h2>
          <ChevronDown
            className={`h-4 w-4 text-themed-dim transition-transform ${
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
              <div className="pt-4 mt-4 border-t border-themed space-y-4">
                <div>
                  <label className="block text-sm font-medium text-themed-muted mb-1.5">
                    Invite Code
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="min-w-0 flex-1 truncate rounded-lg bg-black/5 dark:bg-white/5 px-4 py-2.5 font-mono text-sm text-cyan-500 dark:text-cyan-300 border border-themed">
                      {inviteCode ?? "-"}
                    </code>
                    <Button size="sm" variant="secondary" onClick={copyCode}>
                      {codeCopied ? <Check size={14} /> : <Copy size={14} />}
                      <span className="ml-1.5">
                        {codeCopied ? "Copied" : "Copy"}
                      </span>
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={regenerateCode}
                      isLoading={regenerating}
                    >
                      <RefreshCw size={14} className="mr-1.5" />
                      Regenerate
                    </Button>
                  </div>
                  <p className="mt-1.5 text-xs text-themed-dim">
                    Regenerating will invalidate the current code. Creators with
                    the old code won&apos;t be able to join.
                  </p>
                </div>

                {inviteLink && (
                  <div>
                    <label className="block text-sm font-medium text-themed-muted mb-1.5">
                      Invite Link
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="min-w-0 flex-1 truncate rounded-lg bg-black/5 dark:bg-white/5 px-4 py-2.5 text-sm text-themed-muted font-mono border border-themed">
                        {inviteLink}
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          await navigator.clipboard.writeText(inviteLink);
                          toast.success("Link copied");
                        }}
                      >
                        <Copy size={14} />
                      </Button>
                    </div>
                  </div>
                )}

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
