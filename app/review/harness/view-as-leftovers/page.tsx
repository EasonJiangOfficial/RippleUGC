import { notFound } from "next/navigation";

import { ViewAsLeftoversHarness } from "./ViewAsLeftoversHarness";

/** Dev-only visual harness — see the client component for what it proves. */
export default function ViewAsLeftoversHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <ViewAsLeftoversHarness />;
}
