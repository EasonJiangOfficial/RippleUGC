"use client";

import { useEffect, useState, useCallback } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { MessagingIntegrations } from "@/components/campaigns/MessagingIntegrations";
import { useToast } from "@/lib/toast-context";
import { motion, AnimatePresence } from "framer-motion";
import {
  CheckCircle2,
  XCircle,
  Clock,
  Filter,
  FileVideo,
  Inbox,
  CheckSquare,
  Save,
  Play,
  X,
} from "lucide-react";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";

dayjs.extend(relativeTime);

interface PendingPost {
  readonly id: string;
  readonly description: string;
  readonly scheduledAt: string;
  readonly video: {
    readonly id: string;
    readonly filename: string;
    readonly storagePath: string;
    readonly thumbnailPath: string | null;
    readonly thumbnailUrl: string | null;
    readonly url: string;
    readonly mimeType: string | null;
  } | null;
  readonly user: {
    readonly id: string;
    readonly name: string | null;
    readonly email: string | null;
    readonly image: string | null;
  };
  readonly campaign: {
    readonly id: string;
    readonly name: string;
    readonly color: string;
    readonly brandId: string | null;
  } | null;
}

export default function BrandApprovalPage() {
  const toast = useToast();
  const [posts, setPosts] = useState<readonly PendingPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [actioning, setActioning] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [previewPost, setPreviewPost] = useState<PendingPost | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  useEffect(() => {
    if (!previewPost) {
      setPreviewUrl(null);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    setPreviewUrl(null);
    setPreviewError(null);
    fetch(`/api/brand/approval/${previewPost.id}/stream`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const data = (await r.json()) as { url?: string };
        if (!cancelled && data.url) setPreviewUrl(data.url);
      })
      .catch((e) => {
        if (!cancelled) setPreviewError(e instanceof Error ? e.message : "Failed to load");
      });
    return () => {
      cancelled = true;
    };
  }, [previewPost]);
  const [filterCreator, setFilterCreator] = useState("");
  const [filterCampaign, setFilterCampaign] = useState("");

  // Approval settings (moved from /brand/campaign)
  const [requireApproval, setRequireApproval] = useState<boolean>(false);
  const [approvalMode, setApprovalMode] = useState<string>("ON_SITE");
  const [savingSettings, setSavingSettings] = useState(false);

  // Brand's master campaign — used to embed MessagingIntegrations below.
  const [brandCampaign, setBrandCampaign] = useState<{
    id: string;
    name: string;
    brandId: string;
    brandName: string | null;
  } | null>(null);

  useEffect(() => {
    fetch("/api/brand/campaign")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) {
          setRequireApproval(!!data.requireApproval);
          setApprovalMode(data.approvalMode ?? "ON_SITE");
          if (data.id && data.name && data.brandId) {
            setBrandCampaign({
              id: data.id,
              name: data.name,
              brandId: data.brandId,
              brandName: data.brandName ?? data.name ?? null,
            });
          }
        }
      })
      .catch(() => {});
  }, []);

  const saveApprovalSettings = async () => {
    setSavingSettings(true);
    try {
      const res = await fetch("/api/brand/campaign", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requireApproval, approvalMode }),
      });
      if (!res.ok) throw new Error("Save failed");
      toast.success("Approval settings saved");
    } catch {
      toast.error("Failed to save approval settings");
    } finally {
      setSavingSettings(false);
    }
  };

  const fetchPosts = useCallback(async () => {
    try {
      const res = await fetch("/api/brand/approval");
      if (res.ok) {
        const data = await res.json();
        setPosts(data);
      }
    } catch {
      toast.error("Failed to load pending posts");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    fetchPosts();
  }, [fetchPosts]);

  const handleApprove = async (postId: string) => {
    setActioning(postId);
    try {
      const res = await fetch(`/api/posts/${postId}/approve`, { method: "POST" });
      if (res.ok) {
        toast.success("Post approved");
        setPosts((prev) => prev.filter((p) => p.id !== postId));
      } else {
        const data = await res.json();
        toast.error(data.error ?? "Failed to approve");
      }
    } catch {
      toast.error("Failed to approve post");
    } finally {
      setActioning(null);
    }
  };

  const handleReject = async (postId: string) => {
    if (!rejectReason.trim()) {
      toast.warning("Please provide a rejection reason");
      return;
    }
    setActioning(postId);
    try {
      const res = await fetch(`/api/posts/${postId}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: rejectReason }),
      });
      if (res.ok) {
        toast.success("Post rejected");
        setPosts((prev) => prev.filter((p) => p.id !== postId));
        setRejectingId(null);
        setRejectReason("");
      } else {
        const data = await res.json();
        toast.error(data.error ?? "Failed to reject");
      }
    } catch {
      toast.error("Failed to reject post");
    } finally {
      setActioning(null);
    }
  };

  // Derive filter options
  const creators = Array.from(
    new Map(
      posts.map((p) => [p.user.id, p.user.name ?? p.user.email ?? "Unknown"])
    )
  );
  const campaigns = Array.from(
    new Map(
      posts
        .filter((p) => p.campaign)
        .map((p) => [p.campaign!.id, p.campaign!.name])
    )
  );

  const filtered = posts.filter((p) => {
    if (filterCreator && p.user.id !== filterCreator) return false;
    if (filterCampaign && p.campaign?.id !== filterCampaign) return false;
    return true;
  });

  if (loading) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          Content <span className="font-display italic text-blue-600 dark:text-blue-400">approval</span>
        </h1>
        <p className="text-sm text-themed-muted mt-1">
          Review and approve creator content before it goes live.
        </p>
      </div>

      {/* Approval Settings */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <CheckSquare className="h-5 w-5 text-emerald-500 dark:text-emerald-400" />
          <h2 className="text-base font-semibold text-themed">Approval Settings</h2>
        </div>

        <div className="space-y-5">
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={requireApproval}
              onChange={(e) => setRequireApproval(e.target.checked)}
              className="h-4 w-4 accent-blue-500"
            />
            <span className="text-sm text-themed">
              Require approval before publishing creator posts
            </span>
          </label>

          <div>
            <label className="block text-sm font-medium text-themed-muted mb-2">
              Approval Channel
            </label>
            <div className="flex flex-wrap gap-3">
              {(["ON_SITE", "DISCORD", "SLACK"] as const).map((channel) => (
                <label
                  key={channel}
                  className="flex items-center gap-2 cursor-pointer"
                >
                  <input
                    type="radio"
                    name="approvalMode"
                    value={channel}
                    checked={approvalMode === channel}
                    onChange={() => setApprovalMode(channel)}
                    className="accent-blue-500"
                    disabled={!requireApproval}
                  />
                  <span
                    className={`text-sm ${
                      requireApproval ? "text-themed" : "text-themed-dim"
                    }`}
                  >
                    {channel === "ON_SITE"
                      ? "On-site"
                      : channel === "DISCORD"
                        ? "Discord"
                        : "Slack"}
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <Button onClick={saveApprovalSettings} isLoading={savingSettings} size="sm">
              <Save size={14} className="mr-1.5" />
              Save settings
            </Button>
          </div>
        </div>
      </GlassCard>

      {/* Messaging integrations — brand controls the Discord/Slack channels
          that every creator copy of this brand's campaigns routes to. */}
      {brandCampaign && (
        <MessagingIntegrations
          campaignId={brandCampaign.id}
          campaignName={brandCampaign.name}
          brandId={brandCampaign.brandId}
          brandName={brandCampaign.brandName}
          viewerIsBrand={true}
        />
      )}

      {/* Filters */}
      {posts.length > 0 && (
        <div className="flex items-center gap-3">
          <Filter className="w-4 h-4 text-themed-dim" />
          <select
            value={filterCreator}
            onChange={(e) => setFilterCreator(e.target.value)}
            className="px-3 py-2 rounded-lg surface-card text-sm text-themed focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="">All Creators</option>
            {creators.map(([id, name]) => (
              <option key={id} value={id}>{name}</option>
            ))}
          </select>
          <select
            value={filterCampaign}
            onChange={(e) => setFilterCampaign(e.target.value)}
            className="px-3 py-2 rounded-lg surface-card text-sm text-themed focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="">All Campaigns</option>
            {campaigns.map(([id, name]) => (
              <option key={id} value={id}>{name}</option>
            ))}
          </select>
        </div>
      )}

      {/* Posts */}
      {filtered.length === 0 ? (
        <GlassCard>
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <Inbox className="h-10 w-10 text-themed-dim mb-3" />
            <h2 className="text-base font-semibold text-themed mb-1">All caught up</h2>
            <p className="text-sm text-themed-muted">No posts pending approval.</p>
          </div>
        </GlassCard>
      ) : (
        <div className="space-y-3">
          <AnimatePresence mode="popLayout">
            {filtered.map((post) => (
              <motion.div
                key={post.id}
                layout
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, x: -100, scale: 0.95 }}
                transition={{ type: "spring", stiffness: 400, damping: 25 }}
              >
                <GlassCard className="!p-4">
                  <div className="flex flex-col sm:flex-row gap-4">
                    {/* Video thumbnail — click to preview */}
                    <button
                      type="button"
                      onClick={() => post.video && setPreviewPost(post)}
                      disabled={!post.video}
                      className="group relative w-full sm:w-32 h-24 rounded-lg surface-secondary flex items-center justify-center shrink-0 overflow-hidden cursor-pointer disabled:cursor-default"
                      aria-label={post.video ? "Preview video" : "No video"}
                    >
                      {post.video?.thumbnailUrl ? (
                        <img
                          src={post.video.thumbnailUrl}
                          alt={post.video.filename}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <FileVideo className="w-8 h-8 text-themed-dim" />
                      )}
                      {post.video && (
                        <span className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/40 transition-colors">
                          <Play className="w-7 h-7 text-white opacity-0 group-hover:opacity-100 transition-opacity" fill="currentColor" />
                        </span>
                      )}
                    </button>

                    {/* Details */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1.5">
                        {/* Creator */}
                        <span className="text-sm font-medium text-themed">
                          {post.user.name ?? post.user.email}
                        </span>
                        {/* Campaign */}
                        {post.campaign && (
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium"
                            style={{
                              backgroundColor: `${post.campaign.color}20`,
                              color: post.campaign.color,
                            }}
                          >
                            <span
                              className="w-1.5 h-1.5 rounded-full"
                              style={{ backgroundColor: post.campaign.color }}
                            />
                            {post.campaign.name}
                          </span>
                        )}
                      </div>

                      <p className="text-sm text-themed-muted line-clamp-2 mb-2">
                        {post.description}
                      </p>

                      <div className="flex items-center gap-2 text-xs text-themed-dim">
                        <Clock className="w-3 h-3" />
                        <span>
                          Scheduled for {dayjs(post.scheduledAt).format("MMM D, h:mm A")}
                        </span>
                        <span className="text-themed-dim">
                          ({dayjs(post.scheduledAt).fromNow()})
                        </span>
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex sm:flex-col items-center gap-2 shrink-0">
                      <Button
                        size="sm"
                        variant="primary"
                        className="bg-emerald-600 hover:bg-emerald-700"
                        onClick={() => handleApprove(post.id)}
                        isLoading={actioning === post.id}
                        disabled={!!actioning}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-red-500 hover:bg-red-500/10"
                        onClick={() => {
                          setRejectingId(post.id);
                          setRejectReason("");
                        }}
                        disabled={!!actioning}
                      >
                        <XCircle className="w-3.5 h-3.5 mr-1" />
                        Reject
                      </Button>
                    </div>
                  </div>

                  {/* Rejection reason modal inline */}
                  <AnimatePresence>
                    {rejectingId === post.id && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        className="overflow-hidden"
                      >
                        <div className="mt-4 pt-4 border-t border-themed">
                          <label className="text-xs font-medium text-themed-muted block mb-2">
                            Rejection Reason
                          </label>
                          <textarea
                            value={rejectReason}
                            onChange={(e) => setRejectReason(e.target.value)}
                            placeholder="Explain why this content needs changes..."
                            rows={2}
                            className="w-full px-3.5 py-2.5 rounded-lg surface-card text-themed text-sm placeholder:text-themed-dim focus:outline-none focus:ring-1 focus:ring-red-500 resize-none mb-3"
                          />
                          <div className="flex items-center gap-2">
                            <Button
                              size="sm"
                              variant="primary"
                              className="bg-red-600 hover:bg-red-700"
                              onClick={() => handleReject(post.id)}
                              isLoading={actioning === post.id}
                              disabled={!rejectReason.trim()}
                            >
                              Confirm Reject
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setRejectingId(null)}
                            >
                              Cancel
                            </Button>
                          </div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </GlassCard>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      )}

      {/* Video preview modal */}
      <AnimatePresence>
        {previewPost?.video && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setPreviewPost(null)}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="relative w-full max-w-2xl"
            >
              <button
                type="button"
                onClick={() => setPreviewPost(null)}
                className="absolute -top-10 right-0 text-white/70 hover:text-white transition-colors"
                aria-label="Close preview"
              >
                <X className="w-6 h-6" />
              </button>
              {previewUrl ? (
                <video
                  src={previewUrl}
                  controls
                  autoPlay
                  playsInline
                  className="w-full max-h-[80vh] rounded-xl bg-black"
                />
              ) : (
                <div className="w-full h-64 rounded-xl bg-black flex items-center justify-center">
                  {previewError ? (
                    <p className="text-sm text-red-400">Failed to load video: {previewError}</p>
                  ) : (
                    <Spinner size="lg" />
                  )}
                </div>
              )}
              <div className="mt-3 text-xs text-white/60 text-center">
                {previewPost.video.filename}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
