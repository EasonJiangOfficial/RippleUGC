"use client";

import { notFound } from "next/navigation";
import { AdminEditorsApprovalQueue } from "@/e2e/visual/harness-components/AdminEditorsApprovalQueue";

/**
 * Visual-verification harness — the admin editors tab as the owner's MANUAL
 * APPROVAL QUEUE (owner, 2026-08-11), with pending, active and revoked rows in
 * one table. See `e2e/visual/README.md`.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It renders the REAL tab against a stubbed `fetch` — never a live
 * query, never the (production) database, and it never reaches requireAdmin.
 */
export default function AdminEditorsApprovalHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AdminEditorsApprovalQueue />;
}
