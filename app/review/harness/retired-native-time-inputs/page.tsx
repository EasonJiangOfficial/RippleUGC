import { notFound } from "next/navigation";

import { RetiredNativeTimeInputsHarness } from "./RetiredNativeTimeInputsHarness";

/**
 * Visual-verification harness — every field that used to be a native
 * `<input type="time">`.
 *
 * All five lived on org, VA or auto-post surfaces behind auth, two of them
 * inside a panel that only expands after a seeded fetch resolves, so none can
 * be photographed by a headless capture of the real page. This public dev-only
 * route renders the SHIPPED TimeField — never a copy — so the replacement can
 * be seen in both themes, closed and open.
 *
 * Gated out of production builds. It holds no data and makes no query of its
 * own.
 */
export default function RetiredNativeTimeInputsHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <RetiredNativeTimeInputsHarness />;
}
