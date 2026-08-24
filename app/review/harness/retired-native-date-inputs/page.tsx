import { notFound } from "next/navigation";

import { RetiredNativeDateInputsHarness } from "./RetiredNativeDateInputsHarness";

/**
 * Visual-verification harness — every field that used to be a native
 * `<input type="date">`.
 *
 * All eight lived on admin or brand surfaces behind auth, several inside
 * modals that only open after a seeded fetch resolves, so none of them can be
 * photographed by a headless capture of the real page. This public dev-only
 * route renders the SHIPPED components — never a copy — so the replacement
 * picker can be seen in both themes, closed and open.
 *
 * Gated out of production builds. It holds no data and makes no query of its
 * own; the modals are handed fixture props inline.
 */
export default function RetiredNativeDateInputsHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <RetiredNativeDateInputsHarness />;
}
