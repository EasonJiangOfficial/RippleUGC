import { notFound } from "next/navigation";
import {
  ImpersonatedSidebar,
  type ImpersonatedSidebarCase,
} from "@/e2e/visual/harness-components/ImpersonatedSidebar";

/**
 * Visual-verification harness — the read-only "View as" sidebar in the REAL
 * Sidebar. `?case=creator|editor|stripped`.
 *
 * Gated out of production builds.
 */
export default async function ImpersonatedSidebarHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const sp = await searchParams;
  const kase: ImpersonatedSidebarCase =
    sp.case === "editor" ? "editor" : sp.case === "stripped" ? "stripped" : "creator";

  return <ImpersonatedSidebar kase={kase} />;
}
