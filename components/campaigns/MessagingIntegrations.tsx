"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import {
  MessageSquare,
  Hash,
  Trash2,
  Settings2,
  Check,
  Loader2,
  Plus,
  HelpCircle,
  X,
  Copy,
  ExternalLink,
  CheckCircle2,
} from "lucide-react";

interface Integration {
  id: string;
  platform: "DISCORD" | "SLACK";
  guildName: string | null;
  channelId: string | null;
  channelName: string | null;
  slackTeamName: string | null;
  slackChannelId: string | null;
  slackChannelName: string | null;
  approvalRequired: boolean;
  approvalTimeoutAction: string;
  mentionUserIds: string[];
  mentionRoleIds: string[];
}

interface Channel {
  id: string;
  name: string;
}

interface MessagingIntegrationsProps {
  campaignId: string;
  campaignName: string;
  /** When set, this campaign is owned by a brand. */
  brandId?: string | null;
  /** Brand name used in read-only copy ("Acme routes feedback…"). */
  brandName?: string | null;
  /** Is the current viewer the brand (owner/team)? If yes, show full editor;
   *  if no (creator viewing a brand campaign), show read-only. */
  viewerIsBrand?: boolean;
}

export function MessagingIntegrations({
  campaignId,
  campaignName,
  brandId = null,
  brandName = null,
  viewerIsBrand = false,
}: MessagingIntegrationsProps) {
  const isBrandCampaign = !!brandId;
  const readOnly = isBrandCampaign && !viewerIsBrand;
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [loading, setLoading] = useState(true);
  const [channels, setChannels] = useState<Record<string, Channel[]>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState<string | null>(null);
  const [mentionInput, setMentionInput] = useState("");

  useEffect(() => {
    fetchIntegrations();
  }, [campaignId]);

  const fetchIntegrations = async () => {
    try {
      const res = await fetch(`/api/campaigns/${campaignId}/messaging`);
      if (res.ok) {
        const data: Integration[] = await res.json();
        setIntegrations(data);

        // Auto-expand settings for integrations missing a channel so users know to configure
        const incomplete = data.find((i) =>
          i.platform === "DISCORD" ? !i.channelId : !i.slackChannelId
        );
        if (incomplete) {
          setSettingsOpen(incomplete.id);
          fetchChannels(incomplete.platform);
        }
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  const fetchChannels = async (platform: "DISCORD" | "SLACK") => {
    const endpoint = platform === "DISCORD"
      ? `/api/integrations/discord/channels?campaignId=${campaignId}`
      : `/api/integrations/slack/channels?campaignId=${campaignId}`;
    try {
      const res = await fetch(endpoint);
      if (res.ok) {
        const data = await res.json();
        setChannels((prev) => ({ ...prev, [platform]: data }));
      }
    } catch {
      // ignore
    }
  };

  const handleConnect = async (platform: "discord" | "slack") => {
    setFetchingLink(true);
    setLinkCopied(false);
    try {
      const res = await fetch(`/api/integrations/${platform}/invite-url?campaignId=${campaignId}`);
      if (!res.ok) throw new Error("Failed to generate link");
      const { url } = await res.json();
      setInviteUrl(url);
      setShowInviteLink(platform);
    } catch {
      // Fallback to redirect if URL generation fails
      window.location.href = `/api/integrations/${platform}?campaignId=${campaignId}`;
    } finally {
      setFetchingLink(false);
    }
  };

  const handleDisconnect = async (messagingId: string) => {
    const res = await fetch(
      `/api/campaigns/${campaignId}/messaging?messagingId=${messagingId}`,
      { method: "DELETE" }
    );
    if (res.ok) {
      setIntegrations((prev) => prev.filter((i) => i.id !== messagingId));
    }
  };

  const handleSave = async (integration: Integration) => {
    setSaving(integration.id);
    try {
      const res = await fetch(`/api/campaigns/${campaignId}/messaging`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messagingId: integration.id,
          ...(integration.platform === "DISCORD"
            ? { channelId: integration.channelId, channelName: integration.channelName }
            : { slackChannelId: integration.slackChannelId, slackChannelName: integration.slackChannelName }),
          approvalRequired: integration.approvalRequired,
          approvalTimeoutAction: integration.approvalTimeoutAction,
          mentionUserIds: integration.mentionUserIds,
          mentionRoleIds: integration.mentionRoleIds,
        }),
      });
      if (res.ok) {
        setSaveToast({ message: "Settings saved", isError: false });
        setSettingsOpen(null);
      } else {
        const data = await res.json().catch(() => ({}));
        setSaveToast({ message: data.error || "Failed to save settings", isError: true });
      }
    } catch {
      setSaveToast({ message: "Network error — could not save", isError: true });
    } finally {
      setSaving(null);
      setTimeout(() => setSaveToast(null), 3000);
    }
  };

  const updateIntegration = (id: string, updates: Partial<Integration>) => {
    setIntegrations((prev) =>
      prev.map((i) => (i.id === id ? { ...i, ...updates } : i))
    );
  };

  const handleChannelSelect = (integration: Integration, channelId: string, channelName: string) => {
    if (integration.platform === "DISCORD") {
      updateIntegration(integration.id, { channelId, channelName });
    } else {
      updateIntegration(integration.id, { slackChannelId: channelId, slackChannelName: channelName });
    }
  };

  const addMentionId = (integrationId: string) => {
    if (!mentionInput.trim()) return;
    setIntegrations((prev) =>
      prev.map((i) =>
        i.id === integrationId
          ? { ...i, mentionUserIds: [...i.mentionUserIds, mentionInput.trim()] }
          : i
      )
    );
    setMentionInput("");
  };

  const removeMentionId = (integrationId: string, idx: number) => {
    setIntegrations((prev) =>
      prev.map((i) =>
        i.id === integrationId
          ? { ...i, mentionUserIds: i.mentionUserIds.filter((_, j) => j !== idx) }
          : i
      )
    );
  };

  const [saveToast, setSaveToast] = useState<{ message: string; isError: boolean } | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  const [guideTab, setGuideTab] = useState<"discord" | "slack">("discord");
  const [showInviteLink, setShowInviteLink] = useState<"discord" | "slack" | null>(null);
  const [inviteUrl, setInviteUrl] = useState("");
  const [linkCopied, setLinkCopied] = useState(false);
  const [fetchingLink, setFetchingLink] = useState(false);

  const discordConnected = integrations.some((i) => i.platform === "DISCORD");
  const slackConnected = integrations.some((i) => i.platform === "SLACK");

  // Suppress lint warnings when the vars are only used in editor branch.
  void discordConnected;
  void slackConnected;

  // ─── Read-only view for creators on a brand campaign ──────────────────────
  if (readOnly) {
    const discord = integrations.find((i) => i.platform === "DISCORD");
    const slack = integrations.find((i) => i.platform === "SLACK");
    const hasAny = !!discord || !!slack;
    const brandLabel = brandName ?? "This brand";

    return (
      <GlassCard className="p-5">
        <div className="flex items-center gap-3 mb-3">
          <div className="p-2 rounded-xl border border-black/10 dark:border-white/10">
            <MessageSquare className="w-5 h-5 text-black dark:text-white" />
          </div>
          <div className="min-w-0">
            <h3 className="font-semibold text-black dark:text-white">Auto Feedback</h3>
            <p className="text-xs text-black/50 dark:text-white/50">
              Controlled by the brand
            </p>
          </div>
        </div>

        {loading ? (
          <div className="py-6 text-center">
            <Loader2 className="w-5 h-5 animate-spin mx-auto text-black/30 dark:text-white/30" />
          </div>
        ) : hasAny ? (
          <div className="space-y-2">
            {discord && (
              <div className="rounded-xl border border-black/10 dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.02] p-3 flex items-center gap-3">
                <span className="text-sm font-medium text-black dark:text-white">
                  Discord
                </span>
                <span className="text-xs text-black/50 dark:text-white/50">
                  {discord.guildName ?? "Connected"}
                </span>
                {discord.channelName && (
                  <span className="flex items-center gap-0.5 text-xs text-black/60 dark:text-white/60 bg-black/5 dark:bg-white/10 px-2 py-0.5 rounded-md">
                    <Hash className="w-3 h-3" />
                    {discord.channelName}
                  </span>
                )}
              </div>
            )}
            {slack && (
              <div className="rounded-xl border border-black/10 dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.02] p-3 flex items-center gap-3">
                <span className="text-sm font-medium text-black dark:text-white">
                  Slack
                </span>
                <span className="text-xs text-black/50 dark:text-white/50">
                  {slack.slackTeamName ?? "Connected"}
                </span>
                {slack.slackChannelName && (
                  <span className="flex items-center gap-0.5 text-xs text-black/60 dark:text-white/60 bg-black/5 dark:bg-white/10 px-2 py-0.5 rounded-md">
                    <Hash className="w-3 h-3" />
                    {slack.slackChannelName}
                  </span>
                )}
              </div>
            )}
            <p className="text-xs text-black/50 dark:text-white/50 mt-2">
              {brandLabel} routes feedback to their own workspace for this
              program. {campaignName} posts you submit will be sent there for
              approval.
            </p>
          </div>
        ) : (
          <div className="py-5 text-center border border-dashed border-black/15 dark:border-white/15 rounded-xl">
            <p className="text-sm text-black/50 dark:text-white/50">
              Feedback posts on-site
            </p>
            <p className="text-xs text-black/40 dark:text-white/40 mt-1">
              {brandLabel} hasn't connected Discord or Slack for this program yet.
            </p>
          </div>
        )}
      </GlassCard>
    );
  }

  return (
    <GlassCard className="p-5">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-xl border border-black/10 dark:border-white/10">
            <MessageSquare className="w-5 h-5 text-black dark:text-white" />
          </div>
          <div>
            <h3 className="font-semibold text-black dark:text-white">Auto Feedback</h3>
            <p className="text-xs text-black/50 dark:text-white/50">
              {campaignName} — Connect Discord or Slack for video approval notifications
            </p>
          </div>
        </div>
        <button
          onClick={() => setShowGuide(true)}
          className="flex items-center gap-1.5 text-xs text-black/50 dark:text-white/50 hover:text-black dark:hover:text-white transition-colors"
        >
          <HelpCircle className="w-4 h-4" />
          Setup Guide
        </button>
      </div>

      {/* Setup Guide Modal */}
      {showGuide && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/80" onClick={() => setShowGuide(false)}>
          <div
            className="relative w-full max-w-lg mx-4 max-h-[85vh] overflow-y-auto rounded-2xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setShowGuide(false)}
              className="absolute top-4 right-4 text-black/40 dark:text-white/40 hover:text-black dark:hover:text-white transition-colors"
            >
              <X className="w-5 h-5" />
            </button>

            <h2 className="text-lg font-bold text-black dark:text-white mb-1">Setup Guide</h2>
            <p className="text-xs text-black/50 dark:text-white/50 mb-4">
              Follow these steps to connect the RippleUGC bot to your team's workspace.
            </p>

            {/* Platform tabs */}
            <div className="flex gap-1 mb-5 p-1 rounded-lg bg-black/5 dark:bg-white/5">
              {(["discord", "slack"] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => setGuideTab(tab)}
                  className={`flex-1 text-xs font-medium py-1.5 rounded-md transition-colors ${
                    guideTab === tab
                      ? "bg-white dark:bg-zinc-800 text-black dark:text-white shadow-sm"
                      : "text-black/50 dark:text-white/50 hover:text-black dark:hover:text-white"
                  }`}
                >
                  {tab === "discord" ? "Discord" : "Slack"}
                </button>
              ))}
            </div>

            {guideTab === "discord" ? (
              <>
                {/* Discord Step 1 */}
                <div className="mb-5">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-bold">1</span>
                    <h3 className="text-sm font-semibold text-black dark:text-white">Get the invite link</h3>
                  </div>
                  <p className="text-xs text-black/60 dark:text-white/60 ml-8 mb-2">
                    Click "Connect Discord" below to generate the bot invite link. All required permissions are already included in the link, no manual setup needed.
                  </p>
                </div>

                {/* Discord Step 2 */}
                <div className="mb-5">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-bold">2</span>
                    <h3 className="text-sm font-semibold text-black dark:text-white">Send to the server admin</h3>
                  </div>
                  <p className="text-xs text-black/60 dark:text-white/60 ml-8 mb-2">
                    If you don't have admin access to the brand's Discord server, send the invite link to someone who does. It's fast and simple, they just need to:
                  </p>
                  <ul className="text-xs text-black/60 dark:text-white/60 ml-12 list-disc space-y-1">
                    <li>Click the invite link</li>
                    <li>Select the correct server from the dropdown</li>
                    <li>Click "Authorize", that's it!</li>
                  </ul>
                </div>

                {/* Discord Step 3 */}
                <div className="mb-5">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-bold">3</span>
                    <h3 className="text-sm font-semibold text-black dark:text-white">What the bot does</h3>
                  </div>
                  <p className="text-xs text-black/60 dark:text-white/60 ml-8 mb-2">
                    The bot will send approval notifications with video links to a channel you choose. All permissions are built into the invite link, nothing to configure manually:
                  </p>
                  <div className="ml-8 space-y-1.5">
                    {[
                      { perm: "Send Messages", why: "Post approval notifications to the channel" },
                      { perm: "Embed Links", why: "Format messages with video preview links" },
                      { perm: "Read Messages/View Channels", why: "Access the selected channel" },
                      { perm: "Use External Emojis", why: "Display status icons in messages" },
                    ].map(({ perm, why }) => (
                      <div key={perm} className="flex items-start gap-2 text-xs">
                        <Check className="w-3.5 h-3.5 text-green-500 mt-0.5 shrink-0" />
                        <span className="text-black dark:text-white font-medium">{perm}</span>
                        <span className="text-black/40 dark:text-white/40">{why}</span>
                      </div>
                    ))}
                  </div>
                  <p className="text-xs text-black/50 dark:text-white/50 ml-8 mt-2 italic">
                    Once the bot is on the server, anyone on your team using RippleUGC can connect to it, no need to re-add.
                  </p>
                </div>

                {/* Discord Step 4 */}
                <div className="mb-5">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-bold">4</span>
                    <h3 className="text-sm font-semibold text-black dark:text-white">Select a channel</h3>
                  </div>
                  <p className="text-xs text-black/60 dark:text-white/60 ml-8">
                    Once the bot is added, come back here, click the gear icon on the connected integration, and select which channel should receive approval notifications.
                  </p>
                </div>

                {/* Discord Step 5 */}
                <div className="mb-5">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-bold">5</span>
                    <h3 className="text-sm font-semibold text-black dark:text-white">Add people to ping</h3>
                  </div>
                  <p className="text-xs text-black/60 dark:text-white/60 ml-8">
                    In the settings panel, add the Discord usernames of people who should be notified when a new video needs approval. They'll get an @mention in the channel.
                  </p>
                </div>

                {/* Discord message template */}
                <div className="mt-6 p-4 rounded-xl bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs font-semibold text-black dark:text-white">Message template for the server admin</p>
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(
                          `Hey! I'm using RippleUGC to schedule and manage UGC content. Could you add the approval bot to the server? I'll send you the invite link, just click it, select the server, and hit Authorize. All the permissions are already included in the link so there's nothing to configure. It only takes a few seconds. Once it's added, anyone else on the team using RippleUGC can connect to it too without re-adding. Thanks!`
                        );
                      }}
                      className="flex items-center gap-1 text-xs text-blue-500 hover:text-blue-400 transition-colors"
                    >
                      <Copy className="w-3 h-3" />
                      Copy
                    </button>
                  </div>
                  <p className="text-xs text-black/60 dark:text-white/60 leading-relaxed">
                    Hey! I'm using RippleUGC to schedule and manage UGC content. Could you add the approval bot to the server? I'll send you the invite link, just click it, select the server, and hit Authorize. All the permissions are already included in the link so there's nothing to configure. It only takes a few seconds. Once it's added, anyone else on the team using RippleUGC can connect to it too without re-adding. Thanks!
                  </p>
                </div>
              </>
            ) : (
              <>
                {/* Slack Step 1 */}
                <div className="mb-5">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-[#4A154B] text-white text-xs font-bold">1</span>
                    <h3 className="text-sm font-semibold text-black dark:text-white">Get the install link</h3>
                  </div>
                  <p className="text-xs text-black/60 dark:text-white/60 ml-8 mb-2">
                    Click "Connect Slack" below to generate the app install link. All required permissions are already included, no manual setup needed.
                  </p>
                </div>

                {/* Slack Step 2 */}
                <div className="mb-5">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-[#4A154B] text-white text-xs font-bold">2</span>
                    <h3 className="text-sm font-semibold text-black dark:text-white">Send to the workspace admin</h3>
                  </div>
                  <p className="text-xs text-black/60 dark:text-white/60 ml-8 mb-2">
                    If you're not a workspace admin, send the install link to someone who is. They just need to:
                  </p>
                  <ul className="text-xs text-black/60 dark:text-white/60 ml-12 list-disc space-y-1">
                    <li>Click the install link</li>
                    <li>Review the permissions (all pre-configured)</li>
                    <li>Click "Allow", that's it!</li>
                  </ul>
                </div>

                {/* Slack Step 3 */}
                <div className="mb-5">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-[#4A154B] text-white text-xs font-bold">3</span>
                    <h3 className="text-sm font-semibold text-black dark:text-white">What the bot does</h3>
                  </div>
                  <p className="text-xs text-black/60 dark:text-white/60 ml-8 mb-2">
                    The bot will send approval notifications with video links to a channel you choose. All permissions are built into the install link, nothing to configure manually:
                  </p>
                  <div className="ml-8 space-y-1.5">
                    {[
                      { perm: "Send Messages", why: "Post approval notifications to the channel" },
                      { perm: "Read Channels", why: "List available channels for you to choose from" },
                      { perm: "Join Channels", why: "Automatically join the channel you select" },
                      { perm: "Read Users", why: "Look up usernames for @mentions" },
                    ].map(({ perm, why }) => (
                      <div key={perm} className="flex items-start gap-2 text-xs">
                        <Check className="w-3.5 h-3.5 text-green-500 mt-0.5 shrink-0" />
                        <span className="text-black dark:text-white font-medium">{perm}</span>
                        <span className="text-black/40 dark:text-white/40">{why}</span>
                      </div>
                    ))}
                  </div>
                  <p className="text-xs text-black/50 dark:text-white/50 ml-8 mt-2 italic">
                    Once the app is installed, anyone on your team using RippleUGC can connect to it, no need to reinstall.
                  </p>
                </div>

                {/* Slack Step 4 */}
                <div className="mb-5">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-[#4A154B] text-white text-xs font-bold">4</span>
                    <h3 className="text-sm font-semibold text-black dark:text-white">Select a channel</h3>
                  </div>
                  <p className="text-xs text-black/60 dark:text-white/60 ml-8">
                    Once connected, click the gear icon on the integration and select a channel. The bot will automatically join public channels. For private channels, you'll need to invite the bot first by typing <code className="text-xs bg-black/5 dark:bg-white/10 px-1 py-0.5 rounded">/invite @RippleUGC</code> in that channel.
                  </p>
                </div>

                {/* Slack Step 5 */}
                <div className="mb-5">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-[#4A154B] text-white text-xs font-bold">5</span>
                    <h3 className="text-sm font-semibold text-black dark:text-white">Add people to ping</h3>
                  </div>
                  <p className="text-xs text-black/60 dark:text-white/60 ml-8">
                    In the settings panel, add the Slack usernames of people who should be notified when a new video needs approval. They'll get an @mention in the channel.
                  </p>
                </div>

                {/* Slack message template */}
                <div className="mt-6 p-4 rounded-xl bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs font-semibold text-black dark:text-white">Message template for the workspace admin</p>
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(
                          `Hey! I'm using RippleUGC to schedule and manage UGC content. Could you install the approval bot in our Slack workspace? I'll send you the install link, just click it and hit Allow. All the permissions are already included so there's nothing to configure. It only takes a few seconds. Once it's installed, anyone else on the team using RippleUGC can connect to it too without reinstalling. Thanks!`
                        );
                      }}
                      className="flex items-center gap-1 text-xs text-blue-500 hover:text-blue-400 transition-colors"
                    >
                      <Copy className="w-3 h-3" />
                      Copy
                    </button>
                  </div>
                  <p className="text-xs text-black/60 dark:text-white/60 leading-relaxed">
                    Hey! I'm using RippleUGC to schedule and manage UGC content. Could you install the approval bot in our Slack workspace? I'll send you the install link, just click it and hit Allow. All the permissions are already included so there's nothing to configure. It only takes a few seconds. Once it's installed, anyone else on the team using RippleUGC can connect to it too without reinstalling. Thanks!
                  </p>
                </div>
              </>
            )}

            <button
              onClick={() => setShowGuide(false)}
              className="w-full mt-5 text-sm font-medium text-white dark:text-black bg-black dark:bg-white hover:opacity-80 rounded-xl px-4 py-2.5 transition-opacity"
            >
              Got it
            </button>
          </div>
        </div>,
        document.body
      )}

      {/* Invite Link Popup */}
      {showInviteLink && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/80" onClick={() => setShowInviteLink(null)}>
          <div
            className="relative w-full max-w-md mx-4 rounded-2xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setShowInviteLink(null)}
              className="absolute top-4 right-4 text-black/40 dark:text-white/40 hover:text-black dark:hover:text-white transition-colors"
            >
              <X className="w-5 h-5" />
            </button>

            <h2 className="text-lg font-bold text-black dark:text-white mb-1">
              {showInviteLink === "discord" ? "Discord" : "Slack"} Invite Link
            </h2>
            <p className="text-xs text-black/50 dark:text-white/50 mb-4">
              Send this link to the server admin. Once they authorize the bot, come back and refresh this page.
            </p>

            <div className="flex items-center gap-2 p-3 rounded-xl bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10">
              <input
                type="text"
                readOnly
                value={inviteUrl}
                className="flex-1 text-xs text-black dark:text-white bg-transparent outline-none truncate"
              />
              <button
                onClick={() => {
                  navigator.clipboard.writeText(inviteUrl);
                  setLinkCopied(true);
                  setTimeout(() => setLinkCopied(false), 2000);
                }}
                className="flex items-center gap-1 text-xs text-blue-500 hover:text-blue-400 transition-colors shrink-0"
              >
                {linkCopied ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Copied!
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy
                  </>
                )}
              </button>
            </div>

            <p className="text-xs text-black/40 dark:text-white/40 mt-3">
              You can also open this link yourself if you have admin access to the server.
            </p>

            <div className="flex gap-2 mt-4">
              <a
                href={inviteUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 flex items-center justify-center gap-1.5 text-sm font-medium text-white dark:text-black bg-black dark:bg-white hover:opacity-80 rounded-xl px-4 py-2.5 transition-opacity"
              >
                <ExternalLink className="w-4 h-4" />
                Open Link
              </a>
              <button
                onClick={() => setShowInviteLink(null)}
                className="flex-1 text-sm font-medium text-black dark:text-white bg-black/5 dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/10 rounded-xl px-4 py-2.5 transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {loading ? (
        <div className="py-6 text-center">
          <Loader2 className="w-5 h-5 animate-spin mx-auto text-black/30 dark:text-white/30" />
        </div>
      ) : (
        <>
          {/* Connect buttons — only show when nothing is connected */}
          {integrations.length === 0 && (
            <div className="flex gap-2 mb-4">
              <button
                onClick={() => handleConnect("discord")}
                className="flex items-center gap-1.5 text-xs text-black dark:text-white hover:opacity-70 transition-opacity border border-black/20 dark:border-white/20 rounded-lg px-2.5 py-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                Connect Discord
              </button>
              <button
                onClick={() => handleConnect("slack")}
                className="flex items-center gap-1.5 text-xs text-black dark:text-white hover:opacity-70 transition-opacity border border-black/20 dark:border-white/20 rounded-lg px-2.5 py-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                Connect Slack
              </button>
            </div>
          )}

          {/* Connected integrations */}
          <div className="space-y-3">
            {integrations.map((integration) => {
              const isDiscord = integration.platform === "DISCORD";
              const serverName = isDiscord ? integration.guildName : integration.slackTeamName;
              const selectedChannel = isDiscord
                ? integration.channelName
                : integration.slackChannelName;
              const isOpen = settingsOpen === integration.id;
              const platformChannels = channels[integration.platform] ?? [];

              return (
                <div
                  key={integration.id}
                  className="rounded-xl border border-black/10 dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.02] p-4"
                >
                  {/* Header */}
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-black dark:text-white">
                        {isDiscord ? "Discord" : "Slack"}
                      </span>
                      <span className="text-xs text-black/50 dark:text-white/50">
                        {serverName ?? "Connected"}
                      </span>
                      {selectedChannel && (
                        <span className="flex items-center gap-0.5 text-xs text-black/60 dark:text-white/60 bg-black/5 dark:bg-white/10 px-2 py-0.5 rounded-md">
                          <Hash className="w-3 h-3" />
                          {selectedChannel}
                        </span>
                      )}
                      {integration.approvalRequired && (
                        <span className="text-xs text-black/60 dark:text-white/60 bg-black/5 dark:bg-white/10 px-2 py-0.5 rounded-md">
                          Approval Required
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => {
                          setSettingsOpen(isOpen ? null : integration.id);
                          if (!isOpen && platformChannels.length === 0) {
                            fetchChannels(integration.platform);
                          }
                        }}
                        className="text-xs text-black/40 dark:text-white/40 hover:text-black dark:hover:text-white transition-colors"
                      >
                        <Settings2 className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => handleDisconnect(integration.id)}
                        className="text-xs text-black/40 dark:text-white/40 hover:text-red-500 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Settings panel */}
                  {isOpen && (
                    <div className="mt-4 space-y-4 border-t border-black/10 dark:border-white/10 pt-4">
                      {/* Channel selector */}
                      <div>
                        <label className="block text-xs font-medium text-black/60 dark:text-white/60 mb-1">
                          Channel
                        </label>
                        <select
                          value={isDiscord ? (integration.channelId ?? "") : (integration.slackChannelId ?? "")}
                          onChange={(e) => {
                            const ch = platformChannels.find((c) => c.id === e.target.value);
                            if (ch) handleChannelSelect(integration, ch.id, ch.name);
                          }}
                          className="w-full text-sm rounded-lg bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 text-black dark:text-white px-3 py-2 focus:outline-none focus:border-black/30 dark:focus:border-white/30"
                        >
                          <option value="">Select a channel...</option>
                          {platformChannels.map((ch) => (
                            <option key={ch.id} value={ch.id}>
                              # {ch.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Approval toggle */}
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-sm text-black dark:text-white">Require Approval</p>
                          <p className="text-xs text-black/50 dark:text-white/50">
                            Posts must be approved before publishing
                          </p>
                        </div>
                        <button
                          onClick={() =>
                            updateIntegration(integration.id, {
                              approvalRequired: !integration.approvalRequired,
                            })
                          }
                          className={`relative w-10 h-5 rounded-full transition-colors ${
                            integration.approvalRequired
                              ? "bg-black dark:bg-white"
                              : "bg-black/10 dark:bg-white/10"
                          }`}
                        >
                          <span
                            className={`absolute top-0.5 w-4 h-4 rounded-full transition-transform ${
                              integration.approvalRequired
                                ? "bg-white dark:bg-black translate-x-5"
                                : "bg-black/30 dark:bg-white/30 translate-x-0.5"
                            }`}
                          />
                        </button>
                      </div>

                      {/* Timeout action */}
                      {integration.approvalRequired && (
                        <div>
                          <label className="block text-xs font-medium text-black/60 dark:text-white/60 mb-1">
                            If no one responds before scheduled time
                          </label>
                          <select
                            value={integration.approvalTimeoutAction}
                            onChange={(e) =>
                              updateIntegration(integration.id, {
                                approvalTimeoutAction: e.target.value,
                              })
                            }
                            className="w-full text-sm rounded-lg bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 text-black dark:text-white px-3 py-2 focus:outline-none focus:border-black/30 dark:focus:border-white/30"
                          >
                            <option value="AUTO_APPROVE">Auto-approve and publish</option>
                            <option value="AUTO_REJECT">Auto-reject (skip post)</option>
                          </select>
                        </div>
                      )}

                      {/* Mention user IDs */}
                      <div>
                        <label className="block text-xs font-medium text-black/60 dark:text-white/60 mb-1">
                          People to ping
                        </label>
                        <div className="flex flex-wrap gap-1.5 mb-2">
                          {integration.mentionUserIds.map((uid, idx) => (
                            <span
                              key={idx}
                              className="flex items-center gap-1 text-xs bg-black/5 dark:bg-white/10 text-black dark:text-white px-2 py-1 rounded-md"
                            >
                              {uid}
                              <button
                                onClick={() => removeMentionId(integration.id, idx)}
                                className="hover:text-red-500"
                              >
                                &times;
                              </button>
                            </span>
                          ))}
                        </div>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            placeholder="e.g. johndoe"
                            value={mentionInput}
                            onChange={(e) => setMentionInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                addMentionId(integration.id);
                              }
                            }}
                            className="flex-1 text-sm rounded-lg bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 text-black dark:text-white px-3 py-1.5 focus:outline-none focus:border-black/30 dark:focus:border-white/30"
                          />
                          <button
                            onClick={() => addMentionId(integration.id)}
                            className="text-xs text-black/60 dark:text-white/60 hover:text-black dark:hover:text-white px-2"
                          >
                            Add
                          </button>
                        </div>
                      </div>

                      {/* Save button */}
                      <button
                        onClick={() => handleSave(integration)}
                        disabled={saving === integration.id}
                        className="flex items-center gap-1.5 text-xs font-medium text-white dark:text-black bg-black dark:bg-white hover:opacity-80 rounded-lg px-3 py-1.5 transition-opacity disabled:opacity-50"
                      >
                        {saving === integration.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Check className="w-3.5 h-3.5" />
                        )}
                        Save Settings
                      </button>
                    </div>
                  )}
                </div>
              );
            })}

            {integrations.length === 0 && (
              <div className="py-5 text-center border border-dashed border-black/15 dark:border-white/15 rounded-xl">
                <p className="text-sm text-black/50 dark:text-white/50">
                  No feedback channels connected
                </p>
                <p className="text-xs text-black/40 dark:text-white/40 mt-1">
                  Connect Discord or Slack to get automatic video feedback
                </p>
              </div>
            )}
          </div>
        </>
      )}
      {/* Save toast */}
      {saveToast && (
        <div
          className={`mt-3 flex items-center gap-2 text-xs font-medium px-3 py-2 rounded-lg ${
            saveToast.isError
              ? "bg-red-500/10 text-red-500"
              : "bg-emerald-500/10 text-emerald-500"
          }`}
        >
          {saveToast.isError ? (
            <X className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          )}
          {saveToast.message}
        </div>
      )}
    </GlassCard>
  );
}
