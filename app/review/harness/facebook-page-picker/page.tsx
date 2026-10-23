import { notFound } from "next/navigation";
import { FacebookPagePickerHarness } from "./FacebookPagePickerHarness";

/**
 * Visual-verification harness: the deal page's Facebook card with the Page
 * picker (owner 2026-10-22). `?state=selected|prompt|blocked|single`.
 * Real FacebookPagePicker; the card frame is a stand-in copy of the deal
 * page's. Fixture data only, no live query. Gated out of production builds.
 */
export default async function FacebookPagePickerHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const { state } = await searchParams;
  return <FacebookPagePickerHarness state={state ?? "selected"} />;
}
