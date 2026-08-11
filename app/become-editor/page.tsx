"use client";

/**
 * SELF-SERVE EDITOR SIGNUP — the whole of what the owner asked for on
 * 2026-08-11: *"they should be able to just sign up to Ripple and then start
 * editing… Right now just make them the editor accounts so they can sign up and
 * then I manually approve them."*
 *
 * WHY IT IS ONE PAGE AND NOT A SECOND SIGNUP FLOW
 *   /register already creates the Ripple account, handles email verification,
 *   Google, and `?callbackUrl=`. Duplicating 380 lines of that to add one
 *   checkbox would be two auth flows to keep in step. So an editor "signs up to
 *   Ripple" through the front door and lands HERE, where applying is one button.
 *   Signed-out visitors are sent to /register with a callbackUrl back to this
 *   page, so the two-step journey is one link from the outside.
 *
 * This page owns the SESSION, the state fetch and the POST; the pixels live in
 * components/editor/BecomeEditorCard.tsx so the visual harness can render every
 * state — three of which only exist behind a session and a database row, and
 * are therefore otherwise impossible to actually LOOK AT.
 *
 * WHY /become-editor AND NOT /editor/apply
 *   middleware.ts confines the whole /editor surface to accounts that already
 *   hold an editor seat — which no applicant does, since the seat is minted at
 *   APPROVAL. Anything under /editor would have been unreachable by exactly the
 *   people it is for. Same reasoning as /enable-creator, and the same
 *   public + shell-less classification (lib/route-classification.ts).
 *
 * ⛔ NOT BUILT, deferred by the owner in the same ruling: the example-video
 * submission and its review flow ("I'll build that out later"). This page
 * deliberately asks for nothing but the click.
 */

import { useCallback, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AuthShell } from "@/components/auth/AuthShell";
// RippleLoader, never the retired spinner component: `animate-spin` is banned
// repo-wide and app/__tests__/boot-path-ripple-loader.test.tsx freezes that
// component's consumer allowlist, so a NEW file may not join it.
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  BecomeEditorCard,
  type ApplicationState,
} from "@/components/editor/BecomeEditorCard";

/**
 * The fixed, self-referential auth callback target for this step.
 *
 * ⚠️ NOT EXPORTED, DELIBERATELY. A Next App Router page module may only export
 * `default` plus the framework's own fixed set (`metadata`, `generateMetadata`,
 * `dynamic`, `revalidate`, …). Any extra named export fails the generated
 * `.next/dev/types/app/**\/page.ts` constraint with TS2344 and breaks
 * `next build` — which is exactly what this constant did until now. Nothing
 * outside this file ever imported it, so a local const is the whole fix; if a
 * second consumer ever appears, move it to `lib/`, never re-export it here.
 */
const BECOME_EDITOR_PATH = "/become-editor";

export default function BecomeEditorPage() {
  const { status } = useSession();
  const router = useRouter();
  const [state, setState] = useState<ApplicationState | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  // Unauthenticated → the normal signup machinery, with this step preserved as
  // the destination. "Sign up to Ripple and then start editing", in that order.
  useEffect(() => {
    if (status === "unauthenticated") {
      router.replace(
        `/register?callbackUrl=${encodeURIComponent(BECOME_EDITOR_PATH)}`,
      );
    }
  }, [status, router]);

  useEffect(() => {
    if (status !== "authenticated") return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/become-editor");
        const body = (await res.json()) as { state?: ApplicationState };
        if (!cancelled) setState(body.state ?? "none");
      } catch {
        if (!cancelled) setState("none");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [status]);

  const apply = useCallback(async () => {
    if (working) return;
    setWorking(true);
    setError("");
    try {
      const res = await fetch("/api/become-editor", { method: "POST" });
      const body = (await res.json()) as {
        state?: ApplicationState;
        error?: string;
      };
      if (!res.ok) {
        setError(body.error || "That didn't go through. Try again.");
        setWorking(false);
        return;
      }
      setState(body.state ?? "pending");
    } catch {
      setError("That didn't go through. Try again.");
    }
    setWorking(false);
  }, [working]);

  if (status === "loading" || status === "unauthenticated" || state === null) {
    return (
      <AuthShell>
        <div className="flex h-40 items-center justify-center">
          <RippleLoader variant="inline" label="Loading" size={24} />
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <BecomeEditorCard
        state={state}
        working={working}
        error={error}
        onApply={apply}
      />
    </AuthShell>
  );
}
