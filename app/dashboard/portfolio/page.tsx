/**
 * /dashboard/portfolio — the creator's portfolio settings editor.
 *
 * Auth-gated by middleware (the /dashboard prefix). The editor owns the
 * page heading so View Portfolio can sit on the same row.
 */
import { ProfileEditor } from "@/components/marketplace/ProfileEditor";

export const metadata = {
  title: "Portfolio",
};

export default function DashboardPortfolioPage() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <ProfileEditor />
    </div>
  );
}
