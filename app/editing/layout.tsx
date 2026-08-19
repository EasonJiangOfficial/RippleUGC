import type { Metadata } from "next";
import { requireAssignedEditor } from "@/app/editing/require-assigned-editor";

export const metadata: Metadata = {
  title: "Editing",
  robots: { index: false, follow: false },
};

/**
 * The guard runs HERE, in a server component, before a byte of the page is
 * sent. Read `require-assigned-editor.ts` for why: a hidden nav row is
 * visibility, and this is authorization.
 */
export default async function EditingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requireAssignedEditor();
  return <>{children}</>;
}
