"use client";

import { notFound, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import Link from "next/link";
import { DossierReview } from "./dossier-review";
import { DOSSIER_STATES } from "./real-data";

/**
 * Visual harness for the DOSSIER candidate redesign of /review/[token].
 *
 * Dev only, like every sibling here: `next build` / `next start` / any Vercel
 * deploy run with NODE_ENV=production, so this route 404s there. It renders a
 * standalone candidate component against rows copied out of the local
 * disposable database — never a live query, and no button posts anywhere, so
 * a screenshot can never approve a real post.
 *
 * `?state=` selects the row; see DOSSIER_STATES.
 */
function Inner() {
  const key = useSearchParams().get("state") ?? "pending";
  const entry = DOSSIER_STATES[key];
  if (!entry) {
    return (
      <div style={{ padding: "3rem 1.5rem", fontFamily: "system-ui" }}>
        <p>
          Unknown state <code>{key}</code>. Try one of:
        </p>
        <ul>
          {Object.entries(DOSSIER_STATES).map(([k, v]) => (
            <li key={k}>
              <Link href={`/review/harness/dossier?state=${k}`}>{k}</Link> —{" "}
              {v.label}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return <DossierReview review={entry.review} />;
}

export default function DossierHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
