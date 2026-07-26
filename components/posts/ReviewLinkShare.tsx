"use client";

/**
 * ReviewLinkShare — the ONE place the brand-reviewer share link is rendered.
 *
 * Mounted by both `PostCard` (compact, `variant="card"`) and `PlannerSlideout`
 * (`variant="detail"`). Deliberately a single shared component rather than one
 * copy per surface: this affordance decides whether a bearer credential is put
 * on screen and whether a dead URL is copyable, and two divergent copies of
 * that decision is exactly how one of them ends up wrong.
 *
 * PURELY PRESENTATIONAL. It performs no fetch, holds no post id, and cannot
 * mint. Everything it renders comes from `link`, which the server derived in
 * `lib/review-link/surface.ts`. That is what keeps a planner board of fifty
 * cards at zero extra requests and zero tokens minted as a side effect of
 * rendering.
 *
 * `link === null` means "this post may not have a public link" (no video yet,
 * no brand, or a party has auto-feedback off) and renders NOTHING.
 */
import { useCallback, useRef, useState } from "react";
import { Copy, Check, Link2, AlertTriangle, Ban } from "lucide-react";
import type { ReviewLinkSurface } from "@/lib/review-link/types";

/**
 * Copy `text`, degrading instead of throwing.
 *
 * `navigator.clipboard` is undefined in any NON-SECURE context (plain http on
 * a LAN IP, an embedded webview), so reaching straight for
 * `navigator.clipboard.writeText` is a TypeError, not a rejected promise — a
 * bare try/catch around an await would still crash the click handler in some
 * engines. Probe for the API first, then fall back to the legacy
 * selection-based copy, and only then report failure.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path — a rejected writeText (permissions
    // policy, focus loss) is still recoverable via execCommand.
  }

  try {
    if (typeof document === "undefined") return false;
    const ta = document.createElement("textarea");
    ta.value = text;
    // Keep it off-screen but focusable; `readOnly` stops mobile keyboards.
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand?.("copy") ?? false;
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/** Human expiry hint. Coarse on purpose — the exact second is noise. */
function expiryLabel(expiresAt: string, now: number): string {
  const ms = new Date(expiresAt).getTime() - now;
  if (!Number.isFinite(ms) || ms <= 0) return "Expires soon";
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return "Expires in under an hour";
  if (hours < 24) return `Expires in ${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.round(hours / 24);
  return `Expires in ${days} day${days === 1 ? "" : "s"}`;
}

export interface ReviewLinkShareProps {
  /** Server-derived view. `null` = post ineligible; render nothing. */
  link: ReviewLinkSurface | null;
  /** `card` = one dense row inside a post card; `detail` = slide-out panel. */
  variant?: "card" | "detail";
  className?: string;
}

export function ReviewLinkShare({
  link,
  variant = "card",
  className,
}: ReviewLinkShareProps) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const urlRef = useRef<HTMLElement | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const url = link?.url ?? null;

  const handleCopy = useCallback(
    async (e: React.MouseEvent) => {
      // The post card is itself a click target that routes to /posts/[id], and
      // in the slide-out this sits inside other handlers. Never let a copy
      // navigate the page out from under the user.
      e.preventDefault();
      e.stopPropagation();
      if (!url) return;

      const ok = await copyTextToClipboard(url);
      setCopied(ok);
      setFailed(!ok);
      if (!ok) {
        // Last resort: put the URL in the user's selection so ⌘C works.
        try {
          const node = urlRef.current;
          if (node && typeof window !== "undefined") {
            const range = document.createRange();
            range.selectNodeContents(node);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(range);
          }
        } catch {
          // Selection is a nicety; failure here changes nothing.
        }
      }
      if (resetTimer.current) clearTimeout(resetTimer.current);
      resetTimer.current = setTimeout(() => {
        setCopied(false);
        setFailed(false);
      }, 2500);
    },
    [url],
  );

  // Ineligible → the affordance does not exist for this post.
  if (!link) return null;

  const compact = variant === "card";
  const shell = compact
    ? "flex items-center gap-2 min-w-0 w-full"
    : "flex flex-col gap-2 rounded-xl border border-themed surface-secondary p-3";

  // ── Dead states: no URL is rendered, so nothing dead can be copied. ──────
  if (link.state === "EXPIRED" || link.state === "REVOKED") {
    const revoked = link.state === "REVOKED";
    const Icon = revoked ? Ban : AlertTriangle;
    return (
      <div
        className={`${shell} ${className ?? ""}`}
        data-testid="review-link-share"
        data-review-link-state={link.state}
      >
        <span
          className={`inline-flex items-center gap-1.5 text-xs ${
            revoked
              ? "text-themed-dim"
              : "text-amber-600 dark:text-amber-400"
          }`}
        >
          <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{revoked ? "Review link revoked" : "Review link expired"}</span>
        </span>
        {!compact && (
          <p className="text-xs text-themed-dim">
            {revoked
              ? "This link was switched off and no longer opens. Regenerate one to share this video again."
              : "Links last 7 days. Regenerate one to share this video again."}
          </p>
        )}
      </div>
    );
  }

  // ── Eligible but never shared. Not an error state. ──────────────────────
  if (link.state === "NONE") {
    return (
      <div
        className={`${shell} ${className ?? ""}`}
        data-testid="review-link-share"
        data-review-link-state="NONE"
      >
        <span className="inline-flex items-center gap-1.5 text-xs text-themed-dim">
          <Link2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>No review link yet</span>
        </span>
        {!compact && (
          <p className="text-xs text-themed-dim">
            Once this video is shared for review, the brand&apos;s reviewer link
            appears here to copy.
          </p>
        )}
      </div>
    );
  }

  // ── ACTIVE: the only branch that renders a copyable URL. ────────────────
  return (
    <div
      className={`${shell} ${className ?? ""}`}
      data-testid="review-link-share"
      data-review-link-state="ACTIVE"
    >
      {!compact && (
        <div className="flex items-center gap-1.5 text-xs font-medium text-themed">
          <Link2 className="h-3.5 w-3.5 text-blue-500" aria-hidden="true" />
          <span>Brand review link</span>
        </div>
      )}

      {/* `max-w-xl` on the card: a review URL is ~60 characters, and letting
          the field span a full-width desktop card left the Copy button
          stranded at the far right edge, visually detached from the thing it
          copies. Capping it keeps the pair reading as one control. */}
      <div
        className={`flex items-center gap-2 min-w-0 w-full ${
          compact ? "max-w-xl" : ""
        }`}
      >
        {compact && (
          <Link2
            className="h-3.5 w-3.5 shrink-0 text-blue-500"
            aria-hidden="true"
          />
        )}
        {/* The URL is shown, never used as a `title`/tooltip — a bearer
            credential should not ride along in an attribute that other
            tooling serializes. Truncation keeps a 60-char URL from blowing
            out the card's width. */}
        <code
          ref={urlRef}
          data-testid="review-link-url"
          className="flex-1 min-w-0 truncate rounded-md bg-black/5 px-2 py-1 font-mono text-[11px] leading-5 text-themed-muted dark:bg-white/5"
        >
          {url}
        </code>
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy brand review link"
          data-testid="review-link-copy"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-themed px-2 py-1 text-xs font-medium text-themed transition-colors hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 dark:hover:bg-white/10"
        >
          {copied ? (
            <>
              <Check
                className="h-3.5 w-3.5 text-emerald-500"
                aria-hidden="true"
              />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>

      {/* Politeness: announce the outcome without stealing focus. */}
      <span className="sr-only" role="status" aria-live="polite">
        {copied ? "Review link copied" : failed ? "Copy failed" : ""}
      </span>

      {failed && (
        <p className="w-full text-xs text-amber-600 dark:text-amber-400">
          Couldn&apos;t copy automatically — the link is selected, press
          &#8984;C.
        </p>
      )}

      {!compact && link.expiresAt && (
        <p className="text-xs text-themed-dim">
          {expiryLabel(link.expiresAt, Date.now())}. Anyone with this link can
          watch the video and leave feedback.
        </p>
      )}
    </div>
  );
}
