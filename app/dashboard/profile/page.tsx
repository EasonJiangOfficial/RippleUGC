/**
 * /dashboard/profile — the creator's marketplace profile editor.
 *
 * Auth-gated by middleware (the /dashboard prefix). Renders inside the creator
 * dashboard shell; the editor itself is a client island that fetches + saves
 * via /api/portfolio/profile.
 */
import { ProfileEditor } from "@/components/marketplace/ProfileEditor";

export const metadata = {
  title: "Marketplace profile — RippleUGC",
};

export default function DashboardProfilePage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <header className="mb-6">
        <h1 className="text-2xl font-bold text-themed">Marketplace profile</h1>
        <p className="mt-1 text-themed/70">
          Edit how you appear to brands and opt into the public creator
          directory.
        </p>
      </header>
      <ProfileEditor />
    </div>
  );
}
