"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Mail, X, Send, Check } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useToast } from "@/lib/toast-context";

interface InviteCreatorModalProps {
  open: boolean;
  onClose: () => void;
  onInvited?: () => void;
}

export const InviteCreatorModal = ({
  open,
  onClose,
  onInvited,
}: InviteCreatorModalProps) => {
  const toast = useToast();
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);

  const handleClose = () => {
    if (sending) return;
    setEmail("");
    setSent(false);
    onClose();
  };

  const handleSend = async () => {
    const trimmed = email.trim().toLowerCase();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      toast.error("Enter a valid email address");
      return;
    }
    setSending(true);
    try {
      const res = await fetch("/api/brand/invites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: trimmed }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to send invite");
      }
      setSent(true);
      onInvited?.();
      toast.success(`Invite sent to ${trimmed}`);
      setTimeout(() => {
        setEmail("");
        setSent(false);
        onClose();
      }, 1500);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to send invite");
    } finally {
      setSending(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={handleClose}
          />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
            <motion.div
              className="glass-panel w-full max-w-md p-6 shadow-2xl pointer-events-auto"
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              transition={{ type: "spring", damping: 25, stiffness: 300 }}
            >
              <div className="flex items-start justify-between mb-4">
                <div className="flex items-center gap-3">
                  <div className="rounded-lg p-2 bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)]">
                    <Mail className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-lg font-semibold text-themed">
                      Invite a Creator
                    </h2>
                    <p className="text-xs text-themed-muted mt-0.5">
                      They&apos;ll get an email with a one-click join link.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={sending}
                  className="p-1 rounded-lg text-themed-dim hover:bg-themed-hover hover:text-themed transition-colors disabled:opacity-50"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-4">
                <div>
                  <label
                    htmlFor="invite-email"
                    className="block text-sm font-medium text-themed mb-1.5"
                  >
                    Creator email
                  </label>
                  <Input
                    id="invite-email"
                    type="email"
                    placeholder="creator@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={sending || sent}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !sending && !sent) handleSend();
                    }}
                    autoFocus
                  />
                  <p className="mt-1.5 text-xs text-themed-dim">
                    Invites expire in 7 days. If the creator doesn&apos;t have
                    an account, they&apos;ll be prompted to sign up.
                  </p>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <Button
                    variant="ghost"
                    onClick={handleClose}
                    disabled={sending}
                  >
                    Cancel
                  </Button>
                  <Button
                    onClick={handleSend}
                    disabled={sending || sent || !email.trim()}
                  >
                    {sent ? (
                      <>
                        <Check className="h-4 w-4 mr-1.5" />
                        Sent
                      </>
                    ) : sending ? (
                      "Sending…"
                    ) : (
                      <>
                        <Send className="h-4 w-4 mr-1.5" />
                        Send invite
                      </>
                    )}
                  </Button>
                </div>
              </div>
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>
  );
};
