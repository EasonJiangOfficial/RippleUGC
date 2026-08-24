/**
 * /dashboard/portfolio — the creator's portfolio settings editor.
 *
 * Auth-gated by middleware (the /dashboard prefix). Renders inside the creator
 * dashboard shell; the editor itself is a client island that fetches + saves
 * via /api/portfolio/profile.
 */
import { ProfileEditor } from "@/components/marketplace/ProfileEditor";

export const metadata = {
  title: "Portfolio",
};

export default function DashboardPortfolioPage() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <header className="mb-6">
        <h1 className="text-heading-3 text-themed">Portfolio</h1>
        <p className="mt-1.5 text-body-sm text-themed-muted">
          Edit how brands see you, and copy your share link.
        </p>
      </header>
      <ProfileEditor />
    </div>
  );
}
