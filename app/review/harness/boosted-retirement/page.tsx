import { notFound } from "next/navigation";
import {
  BoostedRetirementSurfaces,
  type BoostedRetirementSurface,
} from "@/e2e/visual/harness-components/BoostedRetirementSurfaces";

/** Local-only fixture: `?surface=wizard|accounts`. Never served in production. */
export default async function Page({ searchParams }: { searchParams?: Promise<Record<string, string | undefined>> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const params = await searchParams;
  const surface: BoostedRetirementSurface = params?.surface === "accounts" ? "accounts" : "wizard";
  return <BoostedRetirementSurfaces surface={surface} />;
}
