"use client";

/**
 * CLIENT-SIDE half of posting maintenance mode.
 *
 * `lib/posting/maintenance.ts` is the server fence: every route that would
 * commit a post to publication returns 503 + POSTING_PAUSED_MESSAGE while
 * `POSTING_PAUSED=true`, and the Railway worker refuses to dispatch. That
 * fence stays exactly as it is. This file is the part that was missing: the
 * UI still OFFERED those controls, so a creator clicked "Schedule Post" and
 * got an error toast instead of being told up front.
 *
 * ── How the flag reaches a button ────────────────────────────────────────
 * `app/layout.tsx` already reads `isPostingPaused()` on the server and hands
 * it to the shell. This provider wraps the same server-read value around the
 * tree, so no component fetches anything and no second source of truth
 * exists. One env var, read once per request, on the server.
 *
 * ── How a control opts in ────────────────────────────────────────────────
 * `<Button requiresPosting>`. That is the whole integration. It mirrors the
 * `allowDuringImpersonation` opt-out that read-only "View as" mode already
 * uses in the same component, so there is one place that knows how to
 * disable a control and explain why, not two.
 *
 * Only controls that COMMIT A POST TO PUBLICATION take the flag. Writing,
 * planning, uploading, editing, dragging a row to another day and handing
 * clips to an editor all stay open, because the server lets them through
 * too. The client gate and the server gate must agree, and the server is the
 * one that decides.
 *
 * ── Fail-safe direction: OPEN ────────────────────────────────────────────
 * The context default is `false` (not paused). A component rendered outside
 * the provider, or a provider that somehow never receives the flag, leaves
 * every control ENABLED and lets the server answer 503. The opposite default
 * would silently lock a fully working app the first time this file is
 * mounted somewhere unexpected, and nobody would be able to tell whether
 * posting was paused or the UI was broken. A stale-open control costs one
 * clear error message; a stale-closed one costs the whole product.
 */

import { createContext, useContext } from "react";
import { Wrench } from "lucide-react";
import { cn } from "@/lib/utils";
import { POSTING_PAUSED_MESSAGE } from "@/lib/posting/maintenance";

/** Default false: see "Fail-safe direction" above. Never flip this to true. */
const PostingPausedContext = createContext(false);

export function PostingPausedProvider({
  paused,
  children,
}: {
  paused: boolean;
  children: React.ReactNode;
}) {
  return (
    <PostingPausedContext.Provider value={paused}>
      {children}
    </PostingPausedContext.Provider>
  );
}

/** True while publishing is paused platform-wide. */
export function usePostingPaused(): boolean {
  return useContext(PostingPausedContext);
}

/**
 * The visible reason that sits under a gated control.
 *
 * A `title` tooltip is not an explanation: it never appears on touch, and a
 * keyboard user tabbing past a disabled button gets nothing at all. The
 * disabled state carries `aria-disabled` and this note carries the words, so
 * both a screen reader and an eye get the same sentence. Renders nothing
 * when posting is live, so it can be dropped in unconditionally.
 */
export function PostingPausedNote({ className = "" }: { className?: string }) {
  const paused = usePostingPaused();
  if (!paused) return null;
  return (
    <p
      role="note"
      data-testid="posting-paused-note"
      className={cn(
        "flex items-start justify-center gap-1.5 text-center text-xs leading-relaxed text-amber-700 dark:text-amber-300",
        className,
      )}
    >
      <Wrench className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{POSTING_PAUSED_MESSAGE}</span>
    </p>
  );
}

/**
 * Gating attributes for a control that is NOT our `<Button>` (a card, a
 * toggle, a plain `<button>`). Spread it on the element. Returns nothing
 * while posting is live, so the call site needs no conditional.
 */
export function postingPausedControlProps(paused: boolean) {
  return paused
    ? ({
        disabled: true,
        "aria-disabled": true,
        "data-posting-paused": "true",
        title: POSTING_PAUSED_MESSAGE,
      } as const)
    : ({} as const);
}
