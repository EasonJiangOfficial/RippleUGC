import { notFound } from "next/navigation";

import { renderSwelloPublicationEmail } from "@/lib/swello/publication-email";

/**
 * Visual-verification harness: the real "is live" email (D9) for a post whose
 * Snapchat row went live while Instagram is still pending. Only the live
 * Snapchat row carries the caveat. Rendered server-side, shown in an iframe
 * as a mail client would. Dev only.
 */
export default function BoostedSnapchatLiveEmailHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  const html = renderSwelloPublicationEmail("SNAPCHAT", [
    { platform: "SNAPCHAT", username: "kenthustles", status: "PUBLISHED", assignedAt: new Date("2026-10-20T15:12:00Z"), publishedAt: new Date("2026-10-20T15:14:31Z"), url: "https://www.snapchat.com/spotlight/harness", facebookCrosspost: false },
    { platform: "INSTAGRAM", username: "kentinvests", status: "SCHEDULED", assignedAt: new Date("2026-10-20T15:40:00Z"), publishedAt: null, url: null, facebookCrosspost: true },
  ]);
  return <iframe title="Snapchat is live email" srcDoc={html} data-testid="snapchat-live-email" className="block h-[900px] w-full max-w-[680px] border border-themed" style={{ backgroundColor: "#ffffff" }} />;
}
