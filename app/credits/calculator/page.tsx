import { redirect } from "next/navigation";

/**
 * The credit calculator is gone (owner, 2026-10-23): credits are bought as
 * packs on `/credits`, with no monthly sizing aid. Old links land there.
 */
export default function CreditCalculatorPage() {
  redirect("/credits");
}
