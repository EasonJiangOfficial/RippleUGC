import { notFound } from "next/navigation";
import { BoostedSnapchatNotLanded } from "@/e2e/visual/harness-components/BoostedSnapchatNotLanded";

/** Visual-verification harness: a Snapchat post that never landed, and the admin Snapchat refund. Dev only. */
export default function BoostedSnapchatNotLandedHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <BoostedSnapchatNotLanded />;
}
