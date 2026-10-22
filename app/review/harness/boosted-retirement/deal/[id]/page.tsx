import { notFound } from "next/navigation";
import { BoostedRetirementSurfaces } from "@/e2e/visual/harness-components/BoostedRetirementSurfaces";

/** Local-only fixture: a converted deal page with the boost-ended prompt. */
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return <BoostedRetirementSurfaces surface="deal" />;
}
