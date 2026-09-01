import { notFound } from "next/navigation";
import {
  AppChromeShell,
  type ChromeBanners,
} from "@/e2e/visual/harness-components/AppChromeShell";

/**
 * Visual-verification harness — the signed-in app chrome (sidebar, mobile top
 * bar, mobile drawer, and the banner stack).
 *
 * `?banners=none|paused|degraded|three-danger|three-warning`, `?drawer=1`,
 * `?plan=trial|pro`, `?rail=1`. Gated out of production builds.
 */
export default async function AppChromeHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{
    banners?: string;
    drawer?: string;
    plan?: string;
    rail?: string;
  }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const sp = await searchParams;
  const banners = (
    ["none", "paused", "degraded", "three-danger", "three-warning"] as const
  ).includes(sp.banners as ChromeBanners)
    ? (sp.banners as ChromeBanners)
    : "none";

  return (
    <AppChromeShell
      kase={{
        banners,
        drawerOpen: sp.drawer === "1",
        plan: sp.plan === "pro" ? "pro" : "trial",
        rail: sp.rail === "1",
      }}
    />
  );
}
