import type { Metadata } from "next";
import { redirectIfLiteEditingLocked } from "@/lib/editor/require-lite-editing";

export const metadata: Metadata = {
  title: "Editing",
  robots: { index: false, follow: false },
};

export default async function AutoEditLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await redirectIfLiteEditingLocked();
  return <>{children}</>;
}
