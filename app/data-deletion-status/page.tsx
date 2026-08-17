import { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Data Deletion Status - RippleUGC",
  description:
    "Track the status of a data deletion request submitted to RippleUGC.",
  alternates: { canonical: "https://rippleugc.com/data-deletion-status" },
};

interface PageProps {
  searchParams: Promise<{ id?: string }>;
}

export default async function DataDeletionStatusPage({
  searchParams,
}: PageProps) {
  const { id } = await searchParams;

  return (
    <div className="min-h-screen bg-white dark:bg-[var(--background)]">
      <header className="border-b border-gray-200 dark:border-gray-800 py-6">
        <div className="max-w-3xl mx-auto px-6">
          <Link
            href="/"
            className="text-sm text-[var(--link)] hover:text-[var(--link)] transition-colors"
          >
            &larr; Back to RippleUGC
          </Link>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-6 py-16">
        <h1 className="text-3xl sm:text-4xl font-bold text-gray-900 dark:text-gray-100 mb-4">
          Data Deletion Request Status
        </h1>

        {id ? (
          <>
            <p className="text-gray-700 dark:text-gray-300 mb-6">
              Your data deletion request was received and processed. Reference
              code:
            </p>
            <code className="block bg-gray-100 dark:bg-gray-800 rounded px-3 py-2 text-sm font-mono mb-6">
              {id}
            </code>
            <p className="text-gray-700 dark:text-gray-300 mb-6">
              All Instagram-related data associated with your account
              (connected account record, encrypted access tokens, fetched
              post metadata, and per-post metrics) has been deleted from our
              database. This deletion is permanent.
            </p>
            <p className="text-gray-700 dark:text-gray-300 mb-6">
              Note: deletion only affects data fetched from Instagram on your
              behalf. Your underlying RippleUGC user account is unaffected.
              To delete your full RippleUGC account, please email{" "}
              <a
                href="mailto:support@rippleugc.com"
                className="text-[var(--link)] hover:underline"
              >
                support@rippleugc.com
              </a>
              .
            </p>
          </>
        ) : (
          <>
            <p className="text-gray-700 dark:text-gray-300 mb-6">
              This page shows the status of a data deletion request. To check
              a specific request, use the link with the reference ID provided
              when the request was submitted (e.g.,{" "}
              <code className="bg-gray-100 dark:bg-gray-800 rounded px-1">
                /data-deletion-status?id=...
              </code>
              ).
            </p>
            <p className="text-gray-700 dark:text-gray-300 mb-6">
              To request data deletion, you can either:
            </p>
            <ul className="list-disc pl-6 mb-6 text-gray-700 dark:text-gray-300 space-y-2">
              <li>
                Open Instagram → Settings → Apps and websites → Active →
                find RippleUGC → Remove. Meta will automatically notify us to
                delete your data.
              </li>
              <li>
                Email{" "}
                <a
                  href="mailto:support@rippleugc.com"
                  className="text-[var(--link)] hover:underline"
                >
                  support@rippleugc.com
                </a>{" "}
                with the subject "Data Deletion Request" and your account
                email.
              </li>
            </ul>
          </>
        )}
      </main>
    </div>
  );
}
