/**
 * WALL 2 — the authoritative SERVER guard on the highest-risk admin surface.
 *
 * Owner (2026-08-27): *"pages as a higher level thing in case I dont want some
 * admins to see certain pages entirely"*.
 *
 * Middleware (Wall 1) reads the JWT, which is a hint. This reads the session
 * and — for a scoped admin — the row, via `requireAdmin("page:escrow")`, so a
 * revoke bites on the very next navigation. It covers `/admin/escrow` and
 * `/admin/escrow/[brandId]`, the two pages that render the manual-adjustment
 * break-glass (POST .../adjust raises API_ADMIN_ESCROW_ADJUST on every use).
 *
 * A full admin is unaffected — `requireAdmin` passes them before any query.
 */
import { redirect } from "next/navigation";
import { hasAdminGrant } from "@/lib/admin-auth";

export default async function EscrowAdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  if (!(await hasAdminGrant("page:escrow"))) redirect("/admin");
  return <>{children}</>;
}
