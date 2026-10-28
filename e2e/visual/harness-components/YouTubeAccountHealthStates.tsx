"use client";

// Real components with synthetic transport. No auth, credentials or DB calls.
import { NewVideoComposer } from "@/components/posts/composer/NewVideoComposer";
import { DriveAutoPostSettings } from "@/components/posts/DriveAutoPostSettings";
import { AccountStatusIndicator } from "@/components/campaigns/AccountStatusIndicator";
import { ToastProvider } from "@/lib/toast-context";
import { accountIsStale } from "@/lib/accounts/client-health";

const accounts = [
  { id: "healthy", platform: "YOUTUBE", username: "Refreshable channel", provider: "YOUTUBE_DIRECT", tokenExpiresAt: "2020-01-01T00:00:00.000Z", tokenExpired: false },
  { id: "reconnect", platform: "YOUTUBE", username: "Reconnect channel", provider: "YOUTUBE_DIRECT", tokenExpiresAt: "2020-01-01T00:00:00.000Z", tokenExpired: true },
];
const campaigns = [{ id: "health-deal", name: "Channel health demo", color: "#2563eb", fulfilment: "NORMAL" as const, connectedAccounts: accounts, defaultHashtags: null, dailyVideos: 1 }];
function installStub() {
  if (typeof window === "undefined") return;
  window.fetch = async (input) => {
    const url = String(input);
    let body: unknown = {};
    if (url === "/api/campaigns") body = campaigns;
    else if (url === "/api/user/plan") body = { isPro: true, softwareFeaturesAvailable: true, proFeaturesAvailable: true, trial: { isTrialing: false } };
    else if (url.includes("/drive-watch")) body = { id: "health-watch", campaignId: "health-deal", folderId: "fixture-folder", folderName: "Ready videos", driveConnected: true, isActive: true, postToAccountIds: ["healthy"], scheduleInterval: 180, scheduleStartTime: "09:00", timezone: "UTC", autoApprove: true, youtubePrivacy: "private", youtubeCategoryId: "22", youtubeMadeForKids: false, captionMode: "filename" };
    else if (url.includes("/api/creator/editors")) body = { orgs: [], sendClips: { allowed: false }, autoEditing: { enabled: false } };
    else if (url.includes("/api/drive/folders")) body = { folders: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
}
export function YouTubeAccountHealthStates() {
  installStub();
  return <ToastProvider><div className="space-y-6">
    <h1 className="text-xl font-semibold text-themed">YouTube account health</h1>
    <p className="text-sm text-themed-muted">Both access tokens have expired. Server health keeps the refreshable channel available and blocks the failed grant.</p>
    <section className="rounded-xl border border-themed p-4 space-y-3">
      <h2 className="font-medium text-themed">Deal account status</h2>
      {accounts.map(account => <AccountStatusIndicator key={account.id} provider={account.provider} usernameLabel={account.username} expired={accountIsStale(account)} />)}
    </section>
    <section className="rounded-xl border border-themed p-4"><h2 className="font-medium text-themed mb-3">Composer</h2><NewVideoComposer campaigns={campaigns} editingAvailable={false} onCreated={() => {}} onConnectAccounts={() => {}} /></section>
    <section className="rounded-xl border border-themed p-4"><h2 className="font-medium text-themed mb-3">Drive targets</h2><DriveAutoPostSettings /></section>
  </div></ToastProvider>;
}
