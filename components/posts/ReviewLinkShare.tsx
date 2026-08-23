"use client";

/**
 * ReviewLinkShare — the ONE place the brand-reviewer share link is rendered.
 *
 * Mounted by `PostCard` (compact, `variant="card"`), `PlannerSlideout`
 * (`variant="detail"`) and every planner row (`variant="row"`). Deliberately a
 * single shared component rather than one copy per surface: this affordance
 * decides whether a bearer credential is put on screen and whether a dead URL
 * is copyable, and two divergent copies of that decision is exactly how one of
 * them ends up wrong.
 *
 * NOTHING IS MINTED BY RENDERING. Everything it draws comes from `link`, which
 * the server derived in `lib/review-link/surface.ts`, so a planner board of
 * fifty rows still costs zero extra requests and mints zero tokens.
 *
 * It CAN mint on a deliberate click, and only then: given a `postId`, the copy
 * affordance re-mints a link whose 7 days have lapsed (see
 * `app/api/posts/[id]/review-link/route.ts` for the full argument). That is
 * what makes the owner's ruling — a link on every row with a video — true on
 * day 400 rather than only for the first week after the video was attached.
 * Without `postId` the component behaves exactly as it did before: a dead link
 * is legible and never copyable, and nothing is ever written.
 *
 * `link === null` means "this post may not have a public link" (no video yet,
 * or a kill switch is thrown) and renders NOTHING.
 *
 * THE OWNER SPECIFIED THIS UI PRECISELY, so the ACTIVE branch below is built to
 * the letter: the URL is visible as text AND is itself a link the creator can
 * click to see exactly what the brand sees, and a copy button appears on hover
 * inside the same field. What the spec did not say — and what makes the
 * difference between a working control and one that silently does not exist on
 * a phone — is handled by `useHoverRevealCapable` and `focus-within`.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, Check, Link2, AlertTriangle, Ban } from "lucide-react";
import type { ReviewLinkSurface } from "@/lib/review-link/types";

/**
 * Is this a pointing device that can hover, on a viewport wide enough for a
 * hover-revealed control to be discoverable?
 *
 * The owner asked for the copy button to appear on hover. Hover is a capability
 * a LOT of devices do not have, and a control that exists only on `:hover`
 * simply DOES NOT EXIST on a phone. So the hover-reveal is applied only where
 * hovering is possible; everywhere else the button is permanently visible.
 *
 * `min-width: 640px` is in the query on purpose and is not redundant with
 * `pointer: fine`: a desktop browser at a narrow width is a fine pointer, but a
 * 390px-wide layout has no room to spare for a control the user has to go
 * looking for. Below `sm` the button is always shown.
 *
 * FAILS VISIBLE. The initial state is `false` (= always show), so a
 * server-render, a browser without `matchMedia`, and the first paint all render
 * the button. The worst case is a button that is briefly visible before it
 * starts hiding — never a button that is missing.
 */
const HOVER_REVEAL_QUERY = "(hover: hover) and (pointer: fine) and (min-width: 640px)";

function useHoverRevealCapable(): boolean {
  const [capable, setCapable] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia(HOVER_REVEAL_QUERY);
    const apply = () => setCapable(mq.matches);
    apply();
    // `addEventListener` on MediaQueryList is unsupported in older Safari;
    // there is no fallback here on purpose — losing the listener only means the
    // reveal mode stops tracking a resize, which degrades to "always visible".
    mq.addEventListener?.("change", apply);
    return () => mq.removeEventListener?.("change", apply);
  }, []);
  return capable;
}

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

/**
 * Ask the server for a live link for `postId`, returning the derived surface or
 * `null` when it refuses.
 *
 * A CLICK, NEVER A RENDER. The route mints through `syncReviewLinkForPost`, so
 * a post that already has a live link gets the SAME token back — this is "make
 * sure there is a working URL", not "rotate".
 *
 * Errors are swallowed into `null` on purpose: every caller here is a copy
 * button, and the only thing it can usefully do with a 409, a 429, or an
 * offline browser is say "that didn't work". The message body would be a
 * distraction in a 10px marker.
 */
async function requestReviewLink(
  postId: string,
): Promise<ReviewLinkSurface | null> {
  try {
    const res = await fetch(
      `/api/posts/${encodeURIComponent(postId)}/review-link`,
      { method: "POST" },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as { reviewLink?: ReviewLinkSurface | null };
    return body?.reviewLink?.url ? body.reviewLink : null;
  } catch {
    return null;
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
  /**
   * `card`   = one dense row inside a post card;
   * `detail` = slide-out panel (the full field + expiry copy);
   * `row`    = a planner table row — see the ROW VARIANT note below.
   */
  variant?: "card" | "detail" | "row";
  /**
   * The post this link belongs to. Supplying it makes the affordance
   * SELF-HEALING: a link whose 7 days lapsed (or a row the backfill never
   * reached) is re-minted on the creator's click instead of reading "expired"
   * forever. Omit it on any surface where the viewer is not the post's owner —
   * `POST /api/posts/[id]/review-link` is scoped to `where: { id, userId }` and
   * would 404 for anyone else.
   *
   * OPTIONAL, and its absence is a real mode rather than an oversight: with no
   * `postId` this component still performs no fetch at all.
   */
  postId?: string;
  className?: string;
}

/**
 * ── ROW VARIANT — the owner's "on all Ripple rows, with a hover copy button" ──
 *
 * A planner row is a 6-column grid at `text-xs` with a 44px thumbnail; there is
 * no room for a 60-character URL, so the row renders a LABEL ("Review link")
 * that is itself the anchor, plus an icon-only copy button. It sits in the same
 * marker stack as "Filled from Drive" and the script-drop chip, which is where
 * a creator already looks for per-row provenance.
 *
 * IT IS ALSO THE CREATOR-VISIBLE INDICATOR, and that is why the LABEL is never
 * hover-gated. Dropping the two-party consent gate (see `lib/review-link/gate.ts`)
 * took away the creator's veto over a public URL pointing at a video on their
 * own connected account. The compensating control is that they can always SEE
 * the link exists on their own row without hovering, clicking, or opening
 * anything. Only the COPY button is revealed on hover — hiding the fact of the
 * link would defeat the point.
 *
 * The reveal binds to the ROW's `group`, not to this component's own box: the
 * owner asked for the button to appear when you hover the row, and a reveal
 * scoped to a 90px chip would make the user hunt for the thing that reveals the
 * thing. `group-focus-within` + `focus-visible` keep it reachable by keyboard,
 * and `useHoverRevealCapable` keeps it permanently visible on touch.
 *
 * STATES: `NONE` renders nothing here (a row is not the place to explain why a
 * pre-auto-mint attach has no token — the slide-out's `detail` variant does
 * that). `EXPIRED` / `REVOKED` render a muted marker with NO url, so a dead
 * link is legible but never copyable.
 */

/**
 * `flex w-fit`, deliberately NOT `inline-flex`.
 *
 * The row's marker stack ("Filled from Drive", the script-drop chip, the
 * format-context chip) is a column of `inline-flex` spans with no separator
 * between them — JSX strips the newline whitespace, so any two that fit on one
 * line render EDGE TO EDGE with no gap. Adding a fourth marker made that
 * collision reachable in the ordinary case (a Drive-filled row with a link
 * read "Filled from DriveReview link"), which the first screenshot caught.
 *
 * A block-level flex box always starts its own line, so the marker cannot
 * collide with whatever precedes it no matter which combination a row has.
 * `w-fit` keeps the box the width of its contents rather than the whole cell,
 * so the button's hover/focus target stays over the control itself.
 */
const ROW_SHELL = "flex w-fit max-w-full items-center gap-1";
export function ReviewLinkShare({
  link,
  variant = "card",
  postId,
  className,
}: ReviewLinkShareProps) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  /** A link minted by THIS component's click, ahead of the parent's refetch. */
  const [minted, setMinted] = useState<ReviewLinkSurface | null>(null);
  const [minting, setMinting] = useState(false);
  const [mintFailed, setMintFailed] = useState(false);
  const urlRef = useRef<HTMLElement | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverReveal = useHoverRevealCapable();

  /**
   * Drop the locally minted link whenever the SERVER's view of it changes.
   *
   * Keyed on the primitives, not on `link`'s object identity: the parent
   * re-derives that object on every fetch, and keying on identity would either
   * wipe a just-minted link on an unrelated re-render or (worse) let a stale
   * local copy outlive a REVOKE that has since landed. When the server catches
   * up with what we minted, its answer wins again.
   */
  useEffect(() => {
    setMinted(null);
  }, [link?.state, link?.url]);

  // What the component actually renders: our fresher local answer if we have
  // one, otherwise the server's.
  const effective = minted ?? link;
  const url = effective?.url ?? null;

  /**
   * Can a click produce a working link for this post?
   *
   * REVOKED is excluded deliberately — see the route header: a kill switch that
   * a copy button undoes is not a kill switch. ACTIVE needs no mint (the URL is
   * already here), so this is exactly "eligible, but there is no live URL".
   */
  const canMint =
    postId != null &&
    effective != null &&
    (effective.state === "EXPIRED" || effective.state === "NONE");

  // Clear the pending "Copied" reset on unmount — the slide-out closes while
  // this timer is in flight every time someone copies and immediately dismisses.
  useEffect(
    () => () => {
      if (resetTimer.current) clearTimeout(resetTimer.current);
    },
    [],
  );

  /**
   * Mint (or re-mint) and adopt the result. Returns the fresh URL, or null.
   *
   * Shared by the row's copy button and the detail panel's regenerate button so
   * the two cannot disagree about what "get me a link" means.
   */
  const mint = useCallback(async (): Promise<string | null> => {
    if (!postId) return null;
    setMinting(true);
    setMintFailed(false);
    try {
      const fresh = await requestReviewLink(postId);
      if (!fresh?.url) {
        setMintFailed(true);
        return null;
      }
      setMinted(fresh);
      return fresh.url;
    } finally {
      setMinting(false);
    }
  }, [postId]);

  const handleMint = useCallback(
    async (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (minting) return;
      await mint();
    },
    [mint, minting],
  );

  const handleCopy = useCallback(
    async (e: React.MouseEvent) => {
      // The post card is itself a click target that routes to /posts/[id], and
      // in the slide-out this sits inside other handlers. Never let a copy
      // navigate the page out from under the user.
      e.preventDefault();
      e.stopPropagation();
      if (minting) return;

      // No live URL in hand → ask the server for one, then copy THAT. The mint
      // and the copy are one gesture on purpose: the owner asked for a copy
      // button, not for a two-step "regenerate, then copy".
      let target = url;
      if (!target) {
        if (!canMint) return;
        target = await mint();
        if (!target) return;
      }

      const ok = await copyTextToClipboard(target);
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
        setMintFailed(false);
      }, 2500);
    },
    [url, canMint, mint, minting],
  );

  // Ineligible → the affordance does not exist for this post. Read from `link`,
  // not `effective`: eligibility is the SERVER's call and a local mint can only
  // ever follow it, never overturn it.
  if (!link) return null;

  if (variant === "row") {
    // A planner row is a click target (opens the slide-out) AND carries
    // dnd-kit's drag listeners on its container. Every interactive element in
    // here therefore stops both the click and an Enter/Space keydown from
    // reaching it — the same guard the row's delete button already uses.
    const stopKeys = (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") e.stopPropagation();
    };

    const state = effective!.state;

    // REVOKED is the ONE dead state a click cannot fix, and that is the whole
    // point of an off-switch. It keeps the muted marker with nothing copyable.
    if (state === "REVOKED") {
      return (
        <span
          data-testid="review-link-share"
          data-review-link-state="REVOKED"
          className={`${ROW_SHELL} text-[10px] text-themed-dim ${className ?? ""}`}
        >
          <Ban className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span className="whitespace-nowrap">Review link revoked</span>
        </span>
      );
    }

    // No live URL AND no way to mint one (no `postId` — i.e. a surface where
    // the viewer is not the post's owner). Exactly the old behaviour: NONE is
    // silent, EXPIRED is a legible, uncopyable marker.
    if (state !== "ACTIVE" && !canMint) {
      if (state === "NONE") return null;
      return (
        <span
          data-testid="review-link-share"
          data-review-link-state="EXPIRED"
          className={`${ROW_SHELL} text-[10px] text-themed-dim ${className ?? ""}`}
        >
          <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span className="whitespace-nowrap">Review link expired</span>
        </span>
      );
    }

    /**
     * ONE AFFORDANCE FOR "THIS ROW HAS A REVIEW LINK", whether or not the
     * current token happens to be alive.
     *
     * The owner's ruling is about the row, not about a token's lifecycle, so a
     * creator should not have to learn what "expired" means or hunt for a
     * regenerate button — they press copy and get a working URL. The visible
     * difference is honest but small: a live link is a blue ANCHOR they can
     * click to see what the brand sees; one that has to be minted first is the
     * same label in dim text, and it turns blue the moment they copy it.
     */
    const live = state === "ACTIVE" && url != null;

    return (
      <span
        data-testid="review-link-share"
        data-review-link-state={state}
        className={`${ROW_SHELL} ${className ?? ""}`}
      >
        {/* ALWAYS VISIBLE — this is the creator's indicator that a public URL
            exists for their video, not a hover-revealed extra. */}
        {live ? (
          <a
            ref={urlRef as React.RefObject<HTMLAnchorElement>}
            href={url ?? undefined}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={stopKeys}
            data-testid="review-link-url"
            className="inline-flex items-center gap-1 rounded text-[10px] font-medium text-[var(--link)] hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] dark:text-[var(--link)]"
          >
            <Link2 className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span className="whitespace-nowrap">Review link</span>
          </a>
        ) : (
          // NOT an anchor: there is no URL yet, and an <a> with no href is a
          // control that lies about being clickable. The copy button beside it
          // is the thing that brings one into existence.
          <span
            data-testid="review-link-label"
            className="inline-flex items-center gap-1 text-[10px] font-medium text-themed-dim"
          >
            <Link2 className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span className="whitespace-nowrap">Review link</span>
          </span>
        )}
        <button
          type="button"
          onClick={handleCopy}
          onKeyDown={stopKeys}
          aria-label="Copy brand review link"
          aria-busy={minting || undefined}
          data-testid="review-link-copy"
          // `p-1` + a 14px glyph, matching the row's delete button — the icon is
          // 10px-scale like everything else in the marker stack, but the HIT
          // AREA must not be, especially on touch where this button is
          // permanently visible and there is no hover to aim with.
          //
          // Never removed from the DOM and never `pointer-events: none`, so it
          // keeps its place in the tab order whichever branch applies.
          className={`inline-flex shrink-0 items-center gap-1 rounded p-1 text-[10px] font-medium text-themed-dim transition-opacity duration-150 hover:bg-black/5 hover:text-themed focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] dark:hover:bg-white/10 ${
            hoverReveal
              ? "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
              : ""
          }`}
        >
          {copied ? (
            <>
              <Check
                className="w-3.5 h-3.5 text-[var(--color-success)]"
                aria-hidden="true"
              />
              <span className="whitespace-nowrap">Copied</span>
            </>
          ) : failed ? (
            <>
              <AlertTriangle
                className="w-3.5 h-3.5 text-[var(--color-warning)]"
                aria-hidden="true"
              />
              <span className="whitespace-nowrap">Press ⌘C</span>
            </>
          ) : mintFailed ? (
            // The mint itself was refused (409/429/offline). Distinct from a
            // clipboard failure: there is nothing to press ⌘C on.
            <>
              <AlertTriangle
                className="w-3.5 h-3.5 text-[var(--color-warning)]"
                aria-hidden="true"
              />
              <span className="whitespace-nowrap">Try again</span>
            </>
          ) : (
            <Copy
              className={`w-3.5 h-3.5 ${minting ? "opacity-50" : ""}`}
              aria-hidden="true"
            />
          )}
        </button>
        <span className="sr-only" role="status" aria-live="polite">
          {copied
            ? "Review link copied"
            : failed
              ? "Copy failed"
              : mintFailed
                ? "Couldn't generate a review link"
                : ""}
        </span>
      </span>
    );
  }

  const compact = variant === "card";
  const shell = compact
    ? "flex items-center gap-2 min-w-0 w-full"
    : "flex flex-col gap-2 rounded-xl border border-themed surface-secondary p-3";

  // From here on the state is the EFFECTIVE one, so a link minted by the
  // regenerate button below immediately renders as the live field rather than
  // waiting for the parent to refetch the post.
  const state = effective!.state;

  /**
   * The regenerate control for the panel variants.
   *
   * The "Regenerate one to share this video again" sentence below predates this
   * and had NO control behind it — the creator was told to do something the
   * product gave them no way to do. This is that control.
   */
  const regenerate = canMint ? (
    <button
      type="button"
      onClick={handleMint}
      disabled={minting}
      aria-busy={minting || undefined}
      data-testid="review-link-regenerate"
      className="inline-flex w-fit items-center gap-1.5 rounded-md border border-themed bg-[var(--surface)] px-2 py-1 text-xs font-medium text-themed transition-colors hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] disabled:opacity-60 dark:hover:bg-white/10"
    >
      <Link2 className="h-3.5 w-3.5 shrink-0 text-[var(--link)]" aria-hidden="true" />
      <span>{minting ? "Getting a link…" : "Get a new link"}</span>
    </button>
  ) : null;

  const mintError = mintFailed ? (
    <p className="text-xs text-[var(--color-warning)]">
      Couldn&apos;t generate a link just now — try again.
    </p>
  ) : null;

  // ── Dead states: no URL is rendered, so nothing dead can be copied. ──────
  if (state === "EXPIRED" || state === "REVOKED") {
    const revoked = state === "REVOKED";
    const Icon = revoked ? Ban : AlertTriangle;
    return (
      <div
        className={`${shell} ${className ?? ""}`}
        data-testid="review-link-share"
        data-review-link-state={state}
      >
        <span
          className={`inline-flex items-center gap-1.5 text-xs ${
            revoked
              ? "text-themed-dim"
              : "text-[var(--color-warning)]"
          }`}
        >
          <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{revoked ? "Review link revoked" : "Review link expired"}</span>
        </span>
        {!compact && (
          <p className="text-xs text-themed-dim">
            {/* REVOKED gets no "regenerate" instruction: `canMint` is false for
                it by design, so telling the creator to regenerate would be the
                same dangling advice this repair removed everywhere else. */}
            {revoked
              ? "This link was switched off and no longer opens. Get a new one to share this video again."
              : "Links last 7 days. Get a new one to share this video again."}
          </p>
        )}
        {!compact && regenerate}
        {!compact && mintError}
      </div>
    );
  }

  // ── Eligible but never shared. Not an error state. ──────────────────────
  if (state === "NONE") {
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
            A reviewer link is created automatically when a video is attached to
            this row. This one hasn&apos;t been given one yet.
          </p>
        )}
        {!compact && regenerate}
        {!compact && mintError}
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
          <Link2 className="h-3.5 w-3.5 text-[var(--link)]" aria-hidden="true" />
          {/* NOT "Brand review link". Owner 2026-08-19: the link "is not tied
              to the community or brand the editor is apart of it's on the
              creator to send it to whoever". Naming it after the brand told
              creators it was scoped to one, which it never was. */}
          <span>Review link</span>
        </div>
      )}

      {/* ── The field: one control, URL + copy ─────────────────────────────
          `group` + `focus-within` is what makes the hover-reveal reachable by
          keyboard: tabbing to the LINK reveals the copy button sitting beside
          it, so the pair can be operated without a mouse at all.

          `max-w-xl` on the card: a review URL is ~60 characters, and letting
          the field span a full-width desktop card left the Copy button
          stranded at the far right edge, visually detached from the thing it
          copies. Capping it keeps the pair reading as one control. */}
      <div
        data-testid="review-link-field"
        className={`group flex items-center gap-2 min-w-0 w-full rounded-md bg-black/5 pr-1 transition-colors focus-within:bg-black/[0.07] dark:bg-white/5 dark:focus-within:bg-white/10 ${
          compact ? "max-w-xl" : ""
        }`}
      >
        <Link2
          className="ml-2 h-3.5 w-3.5 shrink-0 text-[var(--link)]"
          aria-hidden="true"
        />
        {/* THE URL IS A REAL LINK. The owner: "so a creator can just click on
            it and view it themself". New tab so opening the preview does not
            destroy the slide-out they are working in.

            TRUNCATION IS CSS-ONLY (`truncate`), never a JS-shortened string.
            That is deliberate and it is the classic silent bug in this
            pattern: the visible text is clipped by the browser while `href`
            and the value handed to the clipboard remain the COMPLETE url, so
            a copy can never yield a broken half-link.

            No `title` attribute — a bearer credential should not ride along in
            an attribute that other tooling serializes into tooltips and logs. */}
        <a
          ref={urlRef as React.RefObject<HTMLAnchorElement>}
          href={url ?? undefined}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          data-testid="review-link-url"
          // A DOTTED UNDERLINE AT REST, solid + blue on hover. The owner's
          // reason for showing the URL at all is "so a creator can just click
          // on it and view it themself" — and a monospace string in a grey
          // field reads as inert text, not as something to click. The dotted
          // rule is the cheapest honest signal that it is interactive without
          // turning a 60-character token into a loud blue banner.
          className="flex-1 min-w-0 truncate rounded-md py-1 font-mono text-[11px] leading-5 text-themed-muted underline decoration-dotted decoration-1 underline-offset-2 transition-colors hover:text-[var(--link)] hover:decoration-solid focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] dark:hover:text-[var(--link)]"
        >
          {url}
        </a>
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy brand review link"
          data-testid="review-link-copy"
          // REVEAL RULES, in order of importance:
          //   - `hoverReveal === false` (touch, coarse pointer, or a narrow
          //     viewport) → no opacity class at all, so the button is simply
          //     always there. A hover-only control does not exist on a phone.
          //   - otherwise hidden until the group is hovered OR anything inside
          //     it takes focus OR the button itself is focused.
          // It is NEVER removed from the DOM and never gets `pointer-events:
          // none`, so it stays in the tab order and keeps its accessible name
          // whichever branch applies — invisible is a paint state here, not an
          // existence state.
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border border-themed bg-[var(--surface)] px-2 py-1 text-xs font-medium text-themed transition-opacity duration-150 hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] dark:hover:bg-white/10 ${
            hoverReveal
              ? "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
              : ""
          }`}
        >
          {copied ? (
            <>
              <Check
                className="h-3.5 w-3.5 text-[var(--color-success)]"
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
        <p className="w-full text-xs text-[var(--color-warning)]">
          Couldn&apos;t copy automatically — the link is selected, press
          &#8984;C.
        </p>
      )}

      {!compact && effective!.expiresAt && (
        <p className="text-xs text-themed-dim">
          {expiryLabel(effective!.expiresAt!, Date.now())}. Send it to
          anyone. Whoever has this link can watch the video, approve it or
          deny it, and leave you feedback.
        </p>
      )}
    </div>
  );
}
