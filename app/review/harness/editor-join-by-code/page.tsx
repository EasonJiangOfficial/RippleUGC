"use client";

/**
 * Visual-verification harness — /editor/orgs, the editor's JOIN-BY-CODE door.
 *
 * The page itself is behind the editor confinement, so it cannot be captured
 * without a session. `EditorOrgsView` fetches nothing on mount since the
 * browse-and-apply half was deleted (owner, 2026-08-27: *"there is no such
 * thing as an open org"*), so rendering it bare is a faithful first paint.
 *
 * `?theme=dark` wraps in `.dark` DURING RENDER — a post-load
 * `classList.add("dark")` is reverted on boot and the capture comes out light.
 *
 * Gated out of production builds like every other harness under this tree.
 */
import { notFound } from "next/navigation";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { EditorOrgsView } from "@/components/editor/EditorOrgsView";

function Harness() {
  const dark = useSearchParams().get("theme") === "dark";
  return (
    <div className={dark ? "dark bg-background text-foreground" : undefined}>
      <EditorOrgsView />
    </div>
  );
}

export default function EditorJoinByCodeHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <Harness />
    </Suspense>
  );
}
