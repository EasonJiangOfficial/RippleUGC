/**
 * /dashboard/portfolio — the creator's portfolio settings editor.
 *
 * Width matches /settings (`max-w-6xl`). The editor owns the page heading so
 * View Portfolio can sit on the same row.
 */
import { ProfileEditor } from "@/components/marketplace/ProfileEditor";

export const metadata = {
  title: "Portfolio",
};

export default function DashboardPortfolioPage() {
  return (
    <div
      data-testid="portfolio-settings-page"
      className="mx-auto w-full max-w-6xl space-y-5 animate-in fade-in slide-in-from-bottom-4 duration-500"
    >
      <ProfileEditor />
    </div>
  );
}
