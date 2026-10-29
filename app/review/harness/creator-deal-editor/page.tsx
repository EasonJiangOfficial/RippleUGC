import { notFound } from "next/navigation";

import { CreatorDealEditorStates } from "./CreatorDealEditorStates";

/**
 * Visual-verification harness for a coach editing a member's UGC deal from
 * the REAL CreatorIdentityBlock (+ CreatorDealEditor) over a stubbed fetch:
 * one editable chip, one locked chip (a brand-sponsored deal), and the same
 * block under View-as (no editable chip). Click "Edit Spring Push" for the
 * popover (a sheet at 390); `?conflict=1` answers the save with the 409.
 * Gated out of production. Fixture only. No query.
 */
export default async function CreatorDealEditorHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ conflict?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const sp = await searchParams;
  return <CreatorDealEditorStates conflict={sp.conflict === "1"} />;
}
