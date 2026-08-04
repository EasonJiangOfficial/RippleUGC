"use client";

/**
 * InviteCodeBlock — the invite CODE + LINK pair, shared by both org-side
 * invite surfaces (map §3A #6).
 *
 * `components/brand/InviteCreatorsCard` and
 * `components/community/CommunityInviteCard` each carried a verbatim copy of
 * this block plus its own copy of `copyCode` / `regenerateCode`; the ONLY
 * things that ever differed were the regenerate endpoint and one line of hint
 * copy. Everything else about the two cards genuinely diverges (accordion +
 * `InviteCreatorModal` vs. always-open + an inline email form + a
 * sent-invites list), which is why they stay two thin wrappers around this
 * core rather than collapsing into one component — the map's own §3A #6
 * verdict.
 *
 * V2.1: mono data voice for the code and the link (they are identifiers, not
 * prose), hairline field frames at radius 0, no accent — Klein is action,
 * selection, focus and links, and a code you copy is none of those.
 */
import { useState } from "react";
import { Copy, Check, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { cn } from "@/lib/utils";

const LABEL = "mb-1.5 block font-mono text-micro uppercase text-themed-muted";
const FIELD =
  "min-w-0 flex-1 truncate border border-themed bg-[var(--surface-secondary)] px-4 py-2.5 font-mono text-body-sm";

export interface InviteCodeBlockProps {
  code: string | null;
  /** POST endpoint that rotates the code; responds `{ inviteCode }`. */
  regenerateEndpoint: string;
  onRegenerated: (code: string) => void;
  /** Explanatory copy under the code row. */
  hint: string;
  /** Hide Regenerate (e.g. a read-only "viewing as" session). */
  canRegenerate?: boolean;
}

export function InviteCodeBlock({
  code,
  regenerateEndpoint,
  onRegenerated,
  hint,
  canRegenerate = true,
}: InviteCodeBlockProps) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const [regenerating, setRegenerating] = useState(false);

  const link =
    typeof window !== "undefined" && code
      ? `${window.location.origin}/invite/${code}`
      : "";

  const copyCode = async () => {
    if (!code) return;
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const regenerate = async () => {
    if (
      !confirm(
        "Regenerate the invite code? Anyone with the old code or link won't be able to join.",
      )
    )
      return;
    setRegenerating(true);
    try {
      const res = await fetch(regenerateEndpoint, { method: "POST" });
      if (!res.ok) throw new Error("Failed");
      const data = await res.json();
      onRegenerated(data.inviteCode);
      toast.success("Invite code regenerated");
    } catch {
      toast.error("Failed to regenerate code");
    } finally {
      setRegenerating(false);
    }
  };

  return (
    <>
      <div>
        <label className={LABEL}>Invite Code</label>
        {/* flex-wrap: on a narrow card the actions drop to their own line
            instead of being clipped at the card's inner edge (the brand
            accordion wrapper carries overflow-hidden). */}
        <div className="flex flex-wrap items-center gap-2">
          <code className={cn(FIELD, "text-themed")}>{code ?? "—"}</code>
          <Button size="sm" variant="secondary" onClick={copyCode} disabled={!code}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
            <span className="ml-1.5">{copied ? "Copied" : "Copy"}</span>
          </Button>
          {canRegenerate && (
            <Button
              size="sm"
              variant="ghost"
              // ui/Button's ghost variant still carries rounded-xl (Wave 0 did
              // not restyle Button); radius is 0 in V2.1.
              className="rounded-none"
              onClick={regenerate}
              isLoading={regenerating}
              disabled={!code}
            >
              <RefreshCw size={14} className="mr-1.5" />
              Regenerate
            </Button>
          )}
        </div>
        <p className="mt-1.5 text-body-sm text-themed-dim">{hint}</p>
      </div>

      {link && (
        <div>
          <label className={LABEL}>Invite Link</label>
          <div className="flex flex-wrap items-center gap-2">
            <div className={cn(FIELD, "text-themed-muted")}>{link}</div>
            <Button
              size="sm"
              variant="ghost"
              className="rounded-none"
              aria-label="Copy invite link"
              onClick={async () => {
                await navigator.clipboard.writeText(link);
                toast.success("Link copied");
              }}
            >
              <Copy size={14} />
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
