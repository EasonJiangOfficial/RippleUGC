"use client";

/**
 * /become-editor — SELF-SERVE EDITOR SIGNUP.
 *
 * WHY IT IS ONE PAGE AND NOT A SECOND SIGNUP FLOW
 *   /register already creates the Ripple account and handles verification,
 *   Google and `?callbackUrl=`. Duplicating that to add a questionnaire would
 *   be two auth flows to keep in step. So an editor signs up through the front
 *   door and lands HERE, where applying is one form.
 *
 * WHY /become-editor AND NOT /editor/apply
 *   middleware.ts confines the whole /editor surface to accounts that already
 *   hold an editor seat — which no applicant does, since the seat is minted at
 *   APPROVAL. Anything under /editor would have been unreachable by exactly the
 *   people it is for. Same reasoning, and the same public + shell-less
 *   classification, as /enable-creator (lib/route-classification.ts).
 *
 * This page grants NOTHING. It records an application that an admin reviews at
 * /api/admin/editors.
 */
import { useCallback, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { CheckCircle2, Clock3 } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { ApplicationForm } from "./ApplicationForm";
import type { EditorApplicationAnswers } from "@/lib/editor/application";
import type { EditorApplicationState } from "@/lib/editor/provisioning";

/**
 * ⚠️ NOT EXPORTED, DELIBERATELY. A Next App Router page module may only export
 * `default` plus the framework's fixed set; any extra named export fails the
 * generated page-type constraint and breaks `next build`.
 */
const BECOME_EDITOR_PATH = "/become-editor";

interface ApplicationSnapshot {
  state: EditorApplicationState;
  accountEmail: string | null;
  reviewNote: string | null;
  answers: EditorApplicationAnswers | null;
}

export default function BecomeEditorPage() {
  const { status } = useSession();
  const router = useRouter();
  const [snapshot, setSnapshot] = useState<ApplicationSnapshot | null>(null);

  // Unauthenticated → the normal signup machinery, with this step preserved as
  // the destination. "Sign up to Ripple, then apply to edit", in that order.
  useEffect(() => {
    if (status === "unauthenticated") {
      router.replace(
        `/register?callbackUrl=${encodeURIComponent(BECOME_EDITOR_PATH)}`,
      );
    }
  }, [status, router]);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/become-editor");
      const body = (await res.json()) as Partial<ApplicationSnapshot>;
      setSnapshot({
        state: body.state ?? "none",
        accountEmail: body.accountEmail ?? null,
        reviewNote: body.reviewNote ?? null,
        answers: body.answers ?? null,
      });
    } catch {
      setSnapshot({
        state: "none",
        accountEmail: null,
        reviewNote: null,
        answers: null,
      });
    }
  }, []);

  useEffect(() => {
    if (status !== "authenticated") return;
    void load();
  }, [status, load]);

  const submit = useCallback(
    async (answers: EditorApplicationAnswers): Promise<string | null> => {
      const res = await fetch("/api/become-editor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(answers),
      });
      const body = (await res.json().catch(() => null)) as {
        error?: string;
      } | null;
      if (!res.ok) {
        return body?.error ?? "Something went wrong. Try again.";
      }
      await load();
      return null;
    },
    [load],
  );

  if (status !== "authenticated" || !snapshot) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <RippleLoader variant="drop" label="Loading" />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-xl px-4 py-12">
      <h1 className="text-2xl font-semibold text-themed">Edit for Ripple</h1>
      <p className="mt-2 text-sm text-themed-muted">
        Tell us about your work. A human reads every application.
      </p>

      <div className="mt-8">
        {snapshot.state === "approved" ? (
          <Panel
            icon={
              <CheckCircle2
                className="h-6 w-6 text-[var(--color-success)]"
                aria-hidden="true"
              />
            }
            title="You are in"
            body="Your application was approved. Finish the short brief and your queue opens."
          >
            <Link
              href="/editor/onboarding"
              className="mt-4 inline-block text-sm font-medium underline"
            >
              Open your onboarding
            </Link>
          </Panel>
        ) : snapshot.state === "rejected" || snapshot.state === "revoked" ? (
          <Panel
            title="We are not moving forward"
            body={
              snapshot.reviewNote ??
              "Thanks for applying. We are not taking this one further right now."
            }
          />
        ) : (
          <>
            {snapshot.state === "pending" ? (
              <Panel
                icon={
                  <Clock3
                    className="h-6 w-6 text-themed-muted"
                    aria-hidden="true"
                  />
                }
                title="Application received"
                body="We are reading it. You can change your answers below until we do."
              />
            ) : null}
            <div className={snapshot.state === "pending" ? "mt-6" : ""}>
              <ApplicationForm
                initial={snapshot.answers}
                accountEmail={snapshot.accountEmail}
                submitLabel={
                  snapshot.state === "pending"
                    ? "Update my application"
                    : "Send my application"
                }
                onSubmit={submit}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Panel({
  icon,
  title,
  body,
  children,
}: {
  icon?: React.ReactNode;
  title: string;
  body: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="surface-card p-6">
      {icon ? <div className="mb-3">{icon}</div> : null}
      <h2 className="text-base font-semibold text-themed">{title}</h2>
      <p className="mt-2 text-sm text-themed-muted">{body}</p>
      {children}
    </div>
  );
}
