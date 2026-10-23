"use client";

import { useEffect, useState } from "react";
import { signOut, useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { sessionIsEditor } from "@/lib/editor/session";

/** Refresh stale membership claims before entering the editor workspace. */
export default function EditorRefreshPage() {
  const { update } = useSession();
  const router = useRouter();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void update()
      .then((session) => {
        if (!active) return;
        if (sessionIsEditor(session?.user as { role?: string; teamMemberships?: { role?: string }[] } | undefined)) {
          router.replace("/editor");
        } else {
          setFailed(true);
        }
      })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [update, router]);

  return (
    <main className="min-h-screen flex items-center justify-center p-6 text-themed">
      {failed ? (
        <div className="max-w-sm text-center space-y-3">
          <h1 className="text-xl font-semibold">Please sign in again</h1>
          <p className="text-themed-muted">We could not refresh your editor access.</p>
          <button type="button" className="underline" onClick={async () => {
            await signOut({ redirect: false });
            router.replace("/login");
          }}>Go to sign in</button>
        </div>
      ) : <p>Refreshing your editor access…</p>}
    </main>
  );
}
