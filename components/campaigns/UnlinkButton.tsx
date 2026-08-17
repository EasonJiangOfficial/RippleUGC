"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useState } from "react";
import { Link2Off } from "lucide-react";
import { useToast } from "@/lib/toast-context";

interface UnlinkButtonProps {
  unifiedVideoId: string;
  linkId: string;
  onUnlinked: () => void;
}

export function UnlinkButton({
  unifiedVideoId,
  linkId,
  onUnlinked,
}: UnlinkButtonProps) {
  const [loading, setLoading] = useState(false);
  const toast = useToast();

  async function handleUnlink() {
    const confirmed = window.confirm(
      "Remove this post from the matched pair? They won't be auto-matched again."
    );
    if (!confirmed) return;

    setLoading(true);
    try {
      const res = await fetch(
        `/api/unified-videos/${unifiedVideoId}/link/${linkId}`,
        { method: "DELETE" }
      );

      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? "Failed to unlink post");
      }

      onUnlinked();
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to unlink post";
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleUnlink}
      disabled={loading}
      title="Remove from matched pair"
      className="inline-flex items-center justify-center w-6 h-6 rounded-md text-themed/40 hover:text-[var(--color-danger)] hover:bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors duration-150"
    >
      {loading ? (
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />
      ) : (
        <Link2Off className="w-3.5 h-3.5" />
      )}
    </button>
  );
}
