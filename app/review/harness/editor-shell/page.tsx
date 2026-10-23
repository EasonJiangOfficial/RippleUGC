import { notFound } from "next/navigation";

import { EditorShellHarness } from "./EditorShellHarness";

/**
 * Visual-verification harness for the EDITOR SHELL's own top-of-page band.
 *
 * Every other editor harness (`editor-earnings`, `editor-dashboard`, …) mounts
 * the page's VIEW only, so none of them can see what the shell itself puts
 * above the first card — which is exactly where the owner's "weird gap" was.
 * This one mounts the REAL `WorkspaceShell` with the REAL editor nav config.
 *
 * Gated out of production builds, like every harness page.
 */
export default async function EditorShellHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <EditorShellHarness />;
}
