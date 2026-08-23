/**
 * /dashboard/inbox — the creator's marketplace inquiry inbox.
 *
 * Auth-gated by middleware (the /dashboard prefix). Renders inside the creator
 * dashboard shell; the inbox itself is a client island fetching + triaging via
 * /api/creator/inquiries.
 */
import { InboxClient } from "@/components/marketplace/InboxClient";

export const metadata = {
  title: "Inbox — RippleUGC",
};

export default function DashboardInboxPage() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <header className="mb-6">
        <h1 className="text-heading-3 text-themed">Inbox</h1>
        <p className="mt-1.5 text-body-sm text-themed-muted">
          Inquiries from brands who found you on the marketplace.
        </p>
      </header>
      <InboxClient />
    </div>
  );
}
