import { notFound } from "next/navigation";
import { SettingsFacets } from "@/e2e/visual/harness-components/SettingsFacets";
import {
  isFacetName,
  isVariant,
} from "@/e2e/visual/fixtures/settings-facets";

/**
 * Visual-measurement harness — the REAL Settings facet groups (Creator,
 * Community, Brand) against a stubbed transport, so the page's card packing
 * can be MEASURED. /settings is behind auth and behind a database this
 * checkout does not have; see the harness component for the full why.
 *
 * `?facet=creator|community|brand` — exactly one group per load.
 * `?variant=default|empty-lists|no-editor|no-accounts` — the fixture shape.
 *
 * Gated out of production builds, like every other harness route here.
 */
export default async function SettingsFacetsHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ facet?: string; variant?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const sp = await searchParams;
  const facet = isFacetName(sp.facet) ? sp.facet : "creator";
  const variant = isVariant(sp.variant) ? sp.variant : "default";

  return <SettingsFacets facet={facet} variant={variant} />;
}
