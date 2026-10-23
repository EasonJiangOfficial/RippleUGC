import { notFound } from "next/navigation";
import { DealVideosSurfaces } from "@/e2e/visual/harness-components/DealVideosSurfaces";

/**
 * Local-only fixture: the UGC deal page's Posted Videos and Scheduled Posts
 * for a one-platform deal, two three-platform deals and a four-platform deal.
 * The id is the case (single | multi-unmatched | multi-groups | multi-four | empty | error). See DealVideosSurfaces.
 */
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return <DealVideosSurfaces />;
}
