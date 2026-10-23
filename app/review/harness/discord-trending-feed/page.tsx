import { notFound } from "next/navigation";
import { ToastProvider } from "@/lib/toast-context";
import { DiscordTrendingFeedSettings } from "@/components/alerts/DiscordTrendingFeedSettings";

/**
 * Visual-verification harness — the brand "Trending video drops" card, REAL
 * component, fed by the discord-admin fixture. `?state=list-error` is the
 * owner's 2026-10-22 report ("It doesn't show the channel"): Discord refused
 * the channel listing, and the card now says so instead of an empty picker.
 */
export default async function Page({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | undefined>>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const raw = (await searchParams)?.state;
  const state = raw === "list-error" || raw === "list-error-saved" ? raw : "channels";
  return (
    <ToastProvider>
      <div className="max-w-2xl">
        <DiscordTrendingFeedSettings apiBase={`/review/harness/discord-admin/fixture?state=${state}`} />
      </div>
    </ToastProvider>
  );
}
