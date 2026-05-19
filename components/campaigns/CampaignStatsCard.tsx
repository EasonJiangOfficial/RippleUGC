"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { motion } from "framer-motion";
import {
  Eye,
  Heart,
  MessageCircle,
  Share2,
  Bookmark,
  FileText,
  Instagram,
  Youtube,
  User as UserIcon,
  AlertOctagon,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { TikTokIcon } from "@/components/ui/PlatformIcon";

type Platform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

interface ConnectedAccountSummary {
  id: string;
  platform: Platform;
  username: string;
  profilePictureUrl: string | null;
  followersCount: number | null;
  mediaCount: number | null;
}

interface CampaignStatsResponse {
  postCount: number;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  shareCount: number;
  savedCount: number;
  connectedAccounts: ConnectedAccountSummary[];
}

interface CampaignStatsCardProps {
  campaignId: string;
}

// Match the compact-number format used in dashboard + PlannerSlideout
// (e.g. 12.4K, 1.2M) so this card visually agrees with the rest of the app.
function fmtNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

interface MetricTileProps {
  icon: React.ReactNode;
  label: string;
  value: number;
}

function MetricTile({ icon, label, value }: MetricTileProps) {
  return (
    <div className="surface-secondary border border-themed rounded-xl p-3">
      <div className="flex items-center gap-1.5 text-themed-dim mb-1">
        {icon}
        <span className="text-[10px] font-medium uppercase tracking-wider">
          {label}
        </span>
      </div>
      <p className="text-lg font-semibold text-themed tabular-nums">
        {fmtNumber(value)}
      </p>
    </div>
  );
}

function PlatformGlyph({
  platform,
  className,
}: {
  platform: Platform;
  className?: string;
}) {
  if (platform === "INSTAGRAM") {
    return <Instagram className={`${className ?? ""} text-blue-400`} />;
  }
  if (platform === "YOUTUBE") {
    return <Youtube className={`${className ?? ""} text-red-500`} />;
  }
  return <TikTokIcon className={`${className ?? ""} fill-current text-themed`} />;
}

function platformLabel(platform: Platform): string {
  if (platform === "INSTAGRAM") return "Instagram";
  if (platform === "TIKTOK") return "TikTok";
  return "YouTube";
}

function AccountRow({ account }: { account: ConnectedAccountSummary }) {
  const followers = account.followersCount ?? 0;
  const media = account.mediaCount ?? 0;

  return (
    <div className="flex items-center gap-3 surface-secondary border border-themed rounded-xl p-3">
      <div className="relative w-10 h-10 shrink-0 rounded-full overflow-hidden border border-themed bg-white/5 flex items-center justify-center">
        {account.profilePictureUrl ? (
          <Image
            src={account.profilePictureUrl}
            alt={`@${account.username}`}
            fill
            sizes="40px"
            className="object-cover"
            unoptimized
          />
        ) : (
          <UserIcon className="w-5 h-5 text-themed-dim" />
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-sm text-themed truncate">
          <span className="font-medium truncate">@{account.username}</span>
          <span className="text-themed-dim shrink-0">·</span>
          <PlatformGlyph platform={account.platform} className="w-3.5 h-3.5 shrink-0" />
          <span className="text-themed-muted truncate">
            {platformLabel(account.platform)}
          </span>
        </div>
        <div className="text-xs text-themed-dim tabular-nums">
          {fmtNumber(followers)} followers · {fmtNumber(media)} posts
        </div>
      </div>
    </div>
  );
}

function StatsSkeleton() {
  return (
    <div className="animate-pulse">
      <div className="h-4 w-40 rounded surface-secondary mb-4" />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-3">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="surface-secondary border border-themed rounded-xl p-3 h-[68px]"
          />
        ))}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
        {Array.from({ length: 2 }).map((_, i) => (
          <div
            key={i}
            className="surface-secondary border border-themed rounded-xl p-3 h-[68px]"
          />
        ))}
      </div>
      <div className="h-3 w-32 rounded surface-secondary mb-3" />
      <div className="space-y-2">
        {Array.from({ length: 2 }).map((_, i) => (
          <div
            key={i}
            className="surface-secondary border border-themed rounded-xl p-3 h-[60px]"
          />
        ))}
      </div>
    </div>
  );
}

export function CampaignStatsCard({ campaignId }: CampaignStatsCardProps) {
  const [data, setData] = useState<CampaignStatsResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setErrorMessage(null);
    setData(null);

    fetch(`/api/campaigns/${campaignId}/stats`)
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as
          | (CampaignStatsResponse & { error?: string })
          | null;
        if (cancelled) return;
        if (!res.ok) {
          setErrorMessage(json?.error ?? "Couldn't load stats.");
          return;
        }
        setData(json);
      })
      .catch(() => {
        if (!cancelled) setErrorMessage("Couldn't load stats.");
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [campaignId]);

  return (
    <GlassCard className="p-5">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.3 }}
      >
        <h2 className="text-sm font-semibold text-themed mb-4">
          Campaign performance
        </h2>

        {isLoading ? (
          <StatsSkeleton />
        ) : errorMessage ? (
          <div className="py-4 flex items-center gap-2">
            <AlertOctagon className="h-4 w-4 text-themed-dim" />
            <p className="text-xs text-themed-muted">{errorMessage}</p>
          </div>
        ) : data ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-3">
              <MetricTile
                icon={<FileText className="w-3.5 h-3.5" />}
                label="Posts"
                value={data.postCount}
              />
              <MetricTile
                icon={<Eye className="w-3.5 h-3.5" />}
                label="Views"
                value={data.viewCount}
              />
              <MetricTile
                icon={<Heart className="w-3.5 h-3.5" />}
                label="Likes"
                value={data.likeCount}
              />
              <MetricTile
                icon={<MessageCircle className="w-3.5 h-3.5" />}
                label="Comments"
                value={data.commentCount}
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
              <MetricTile
                icon={<Share2 className="w-3.5 h-3.5" />}
                label="Shares"
                value={data.shareCount}
              />
              <MetricTile
                icon={<Bookmark className="w-3.5 h-3.5" />}
                label="Saved"
                value={data.savedCount}
              />
            </div>

            <h3 className="text-xs font-medium uppercase tracking-wider text-themed-dim mb-2">
              Connected accounts
            </h3>
            {data.connectedAccounts.length === 0 ? (
              <p className="text-xs text-themed-muted py-2">
                No accounts connected yet.
              </p>
            ) : (
              <div className="space-y-2">
                {data.connectedAccounts.map((account) => (
                  <AccountRow key={account.id} account={account} />
                ))}
              </div>
            )}
          </>
        ) : null}
      </motion.div>
    </GlassCard>
  );
}
