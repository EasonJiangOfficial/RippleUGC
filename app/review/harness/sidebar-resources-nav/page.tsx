import { notFound } from "next/navigation";
import { OrgResourcesSidebarNav } from "@/e2e/visual/harness-components/OrgResourcesSidebarNav";

/**
 * Visual-verification harness — the new `resources` sidebar entry (#1165) in
 * the REAL Sidebar, for both org navs and for the hidden case.
 * `?org=community|brand&hidden=0|1`.
 *
 * Gated out of production builds.
 */
export default async function SidebarResourcesNavHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ org?: string; hidden?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const sp = await searchParams;
  return (
    <OrgResourcesSidebarNav
      kase={{
        orgType: sp.org === "brand" ? "BRAND" : "COMMUNITY",
        hideResources: sp.hidden === "1",
      }}
    />
  );
}
