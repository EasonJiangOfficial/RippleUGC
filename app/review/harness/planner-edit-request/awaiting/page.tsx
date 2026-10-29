import { notFound } from "next/navigation";
import { AwaitingHarness } from "./AwaitingHarness";

/** Visual-verification harness: the awaiting-final-video card, uncharged vs charged. Dev only. */
export default function AwaitingHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AwaitingHarness />;
}
