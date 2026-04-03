"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Spinner } from "@/components/ui/Spinner";
import { Confetti } from "@/components/ui/Confetti";
import { useToast } from "@/lib/toast-context";
import { playDing, playFanfare } from "@/lib/sounds";
import { motion, AnimatePresence } from "framer-motion";
import {
  UploadCloud,
  CheckCircle2,
  Clock,
  X,
  Video as VideoIcon,
  Instagram,
  ChevronDown,
  Folders,
  Link,
  Hash,
  MessageSquare,
  Zap,
  Calendar,
  Sparkles,
  FolderOpen,
} from "lucide-react";
import { PostPlanner } from "@/components/posts/PostPlanner";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { BatchDriveModal } from "@/components/posts/BatchDriveModal";
import { PerformanceGraph } from "@/components/posts/PerformanceGraph";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { isTutorialActive, markTutorialPostCreated, advancePhase } from "@/lib/tutorial-state";

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Convert a Date to a `datetime-local` string in the user's local timezone */
function toLocalDatetimeString(d: Date): string {
  const offset = d.getTimezoneOffset();
  const local = new Date(d.getTime() - offset * 60_000);
  return local.toISOString().slice(0, 16);
}

/** Get the current local time as a `datetime-local` min value */
function getLocalNow(): string {
  return toLocalDatetimeString(new Date());
}

// ─── Quick schedule presets ──────────────────────────────────────────────────

function getQuickSchedules(): { label: string; value: string }[] {
  const now = new Date();

  const inHours = (h: number) => {
    const d = new Date(now.getTime() + h * 60 * 60 * 1000);
    return toLocalDatetimeString(d);
  };

  const tomorrow9am = () => {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    return toLocalDatetimeString(d);
  };

  const tomorrow6pm = () => {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    d.setHours(18, 0, 0, 0);
    return toLocalDatetimeString(d);
  };

  return [
    { label: "In 1 hour", value: inHours(1) },
    { label: "In 3 hours", value: inHours(3) },
    { label: "Tomorrow 9 AM", value: tomorrow9am() },
    { label: "Tomorrow 6 PM", value: tomorrow6pm() },
  ];
}

// ─── Types ───────────────────────────────────────────────────────────────────

interface CampaignAccount {
  id: string;
  platform: string;
  username: string;
  tokenExpiresAt: string | null;
}

interface MessagingIntegrationInfo {
  id: string;
  platform: string;
  approvalRequired: boolean;
}

interface Campaign {
  id: string;
  name: string;
  color: string | null;
  defaultHashtags?: string | null;
  connectedAccounts: CampaignAccount[];
  messagingIntegrations?: MessagingIntegrationInfo[];
}

// ─── Constants ───────────────────────────────────────────────────────────────

const STORAGE_KEY = "create-post-draft";
const MAX_DESC_LENGTH = 2200;
const MAX_HASHTAGS = 5;


// ─── Page ────────────────────────────────────────────────────────────────────

export default function CreatePostPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();

  // Restore persisted form state from localStorage
  const getSavedDraft = () => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  };
  const saved = typeof window !== "undefined" ? getSavedDraft() : null;

  // ─── Form state ────────────────────────────────────────────────────────────

  const [uploadMode, setUploadMode] = useState<"file" | "drive">(
    saved?.uploadMode ?? "file"
  );
  const [file, setFile] = useState<File | null>(null);
  const [driveUrl, setDriveUrl] = useState(saved?.driveUrl ?? "");
  const [description, setDescription] = useState(saved?.description ?? "");
  const [hashtags, setHashtags] = useState(saved?.hashtags ?? "");
  const [scheduledAt, setScheduledAt] = useState(saved?.scheduledAt ?? "");
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [selectedCampaignId, setSelectedCampaignId] = useState(
    saved?.selectedCampaignId ?? ""
  );
  const [selectedAccounts, setSelectedAccounts] = useState<Set<string>>(
    new Set(saved?.selectedAccounts ?? [])
  );
  const [feedbackEnabled, setFeedbackEnabled] = useState<boolean>(
    saved?.feedbackEnabled ?? true
  );

  // ─── Plan status state ─────────────────────────────────────────────────────
  const [uploadLimit, setUploadLimit] = useState<{ today: number; limit: number } | null>(null);
  const [isPro, setIsPro] = useState(false);

  useEffect(() => {
    fetch("/api/user/plan")
      .then((r) => r.ok ? r.json() : null)
      .then((data) => {
        if (data?.uploads) setUploadLimit(data.uploads);
        // Pro OR active trial = full features; free (expired trial) = limited
        setIsPro(data?.isPro || data?.trial?.isTrialing || false);
      })
      .catch(() => {});
  }, []);

  // ─── UI state ──────────────────────────────────────────────────────────────

  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [showConfetti, setShowConfetti] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [videoPreviewUrl, setVideoPreviewUrl] = useState<string | null>(null);
  const [videoThumbUrl, setVideoThumbUrl] = useState<string | null>(null);

  // ─── Planner slideout state ──────────────────────────────────────────────
  const [slideoutOpen, setSlideoutOpen] = useState(false);
  const [slideoutCampaignId, setSlideoutCampaignId] = useState("");
  const [slideoutDate, setSlideoutDate] = useState("");
  const [slideoutPostId, setSlideoutPostId] = useState<string | undefined>();
  const [slideoutSlotIndex, setSlideoutSlotIndex] = useState<number>(0);
  const [plannerKey, setPlannerKey] = useState(0);

  // (Performance graph fetches its own data via /api/posts/graph-data)

  // ─── Batch upload modal state ────────────────────────────────────────────
  const [batchModalOpen, setBatchModalOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const formDirtyRef = useRef(false);

  // ─── Derived ───────────────────────────────────────────────────────────────

  const selectedCampaign = campaigns.find((c) => c.id === selectedCampaignId);
  const hasMessagingConnected = (selectedCampaign?.messagingIntegrations?.length ?? 0) > 0;
  const campaignAccounts = (selectedCampaign?.connectedAccounts ?? []).filter(
    (a) => {
      if (!a.tokenExpiresAt) return true;
      return new Date(a.tokenExpiresAt) > new Date();
    }
  );

  const hasVideo = uploadMode === "file" ? !!file : !!driveUrl.trim();
  const feedbackBlocked = feedbackEnabled && !hasMessagingConnected;
  const isFormReady =
    hasVideo &&
    !!selectedCampaignId &&
    selectedAccounts.size > 0 &&
    !!scheduledAt &&
    !feedbackBlocked;

  // ─── Track dirty state ─────────────────────────────────────────────────────

  useEffect(() => {
    formDirtyRef.current =
      !!file ||
      !!driveUrl.trim() ||
      !!description.trim() ||
      !!hashtags.trim() ||
      !!scheduledAt;
  }, [file, driveUrl, description, hashtags, scheduledAt]);

  // ─── Unsaved changes guard ─────────────────────────────────────────────────

  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (formDirtyRef.current && !success) {
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [success]);

  // ─── Persist draft ─────────────────────────────────────────────────────────

  useEffect(() => {
    const draft = {
      uploadMode,
      driveUrl,
      description,
      hashtags,
      scheduledAt,
      selectedCampaignId,
      selectedAccounts: Array.from(selectedAccounts),
      feedbackEnabled,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
  }, [
    uploadMode,
    driveUrl,
    description,
    hashtags,
    scheduledAt,
    selectedCampaignId,
    selectedAccounts,
    feedbackEnabled,
  ]);

  // ─── Prefill from calendar ─────────────────────────────────────────────────

  useEffect(() => {
    const prefill = searchParams.get("scheduledAt");
    if (prefill) {
      const d = new Date(prefill);
      if (!isNaN(d.getTime())) {
        setScheduledAt(toLocalDatetimeString(d));
      }
    }
  }, [searchParams]);

  // ─── Tutorial mode detection ─────────────────────────────────────────────

  const [inTutorialMode, setInTutorialMode] = useState(false);

  useEffect(() => {
    setInTutorialMode(isTutorialActive());
  }, []);

  // ─── Fetch campaigns ──────────────────────────────────────────────────────

  useEffect(() => {
    fetch("/api/campaigns")
      .then((res) => {
        if (!res.ok) throw new Error(`Campaigns API error: ${res.status}`);
        return res.json();
      })
      .then((data: Campaign[]) => {
        setCampaigns(data);

        // In tutorial mode, auto-select the tutorial campaign and pre-fill
        if (inTutorialMode) {
          const tutCampaign = data.find((c) => c.name.startsWith("[Tutorial] "));
          if (tutCampaign) {
            setSelectedCampaignId(tutCampaign.id);
            const validIds = (tutCampaign.connectedAccounts ?? [])
              .filter(
                (a) =>
                  !a.tokenExpiresAt ||
                  new Date(a.tokenExpiresAt) > new Date()
              )
              .map((a) => a.id);
            setSelectedAccounts(new Set(validIds));
            setHashtags(tutCampaign.defaultHashtags ?? "#ugc #creator #collab");
            setDescription("Check out this amazing product! The quality is insane 🔥 Honestly can't stop using it.");
            // Set schedule to 1 hour from now
            const oneHour = new Date(Date.now() + 3600000);
            setScheduledAt(toLocalDatetimeString(oneHour));
          }
          return;
        }

        if (!saved?.selectedCampaignId && data.length === 1) {
          const campaign = data[0];
          setSelectedCampaignId(campaign.id);
          const validIds = (campaign.connectedAccounts ?? [])
            .filter(
              (a) =>
                !a.tokenExpiresAt ||
                new Date(a.tokenExpiresAt) > new Date()
            )
            .map((a) => a.id);
          setSelectedAccounts(new Set(validIds));
          setHashtags(campaign.defaultHashtags ?? "");
        } else if (saved?.selectedCampaignId) {
          // Reconcile saved selectedAccounts with actual DB accounts
          // to remove stale IDs from deleted/recreated accounts
          const campaign = data.find((c) => c.id === saved.selectedCampaignId);
          if (campaign) {
            const validAccountIds = new Set(
              (campaign.connectedAccounts ?? [])
                .filter(
                  (a) =>
                    !a.tokenExpiresAt ||
                    new Date(a.tokenExpiresAt) > new Date()
                )
                .map((a) => a.id)
            );
            const savedIds: string[] = saved.selectedAccounts ?? [];
            const reconciled = savedIds.filter((id: string) => validAccountIds.has(id));
            // If all saved IDs were stale, auto-select all valid accounts
            setSelectedAccounts(
              new Set(reconciled.length > 0 ? reconciled : Array.from(validAccountIds))
            );
          }
        }
      })
      .catch(console.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inTutorialMode]);

  // ─── Video preview URL ────────────────────────────────────────────────────

  useEffect(() => {
    if (!file) {
      setVideoPreviewUrl(null);
      setVideoThumbUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setVideoPreviewUrl(url);
    setVideoThumbUrl(null);

    // Generate a thumbnail frame for fallback (handles HEVC/MOV that Chrome can't play)
    const vid = document.createElement("video");
    vid.preload = "auto";
    vid.muted = true;
    vid.playsInline = true;
    vid.src = url;

    const handleLoaded = () => {
      vid.currentTime = 0.1;
    };
    const handleSeeked = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = vid.videoWidth;
        canvas.height = vid.videoHeight;
        canvas.getContext("2d")?.drawImage(vid, 0, 0);
        setVideoThumbUrl(canvas.toDataURL("image/jpeg", 0.8));
      } catch {
        // Canvas capture failed — no thumbnail
      }
    };
    vid.addEventListener("loadeddata", handleLoaded);
    vid.addEventListener("seeked", handleSeeked);

    return () => {
      vid.removeEventListener("loadeddata", handleLoaded);
      vid.removeEventListener("seeked", handleSeeked);
      vid.src = "";
      URL.revokeObjectURL(url);
    };
  }, [file]);

  // ─── Handlers ──────────────────────────────────────────────────────────────

  const handleCampaignChange = (campaignId: string) => {
    setSelectedCampaignId(campaignId);
    const campaign = campaigns.find((c) => c.id === campaignId);
    const validIds = (campaign?.connectedAccounts ?? [])
      .filter(
        (a) => !a.tokenExpiresAt || new Date(a.tokenExpiresAt) > new Date()
      )
      .map((a) => a.id);
    setSelectedAccounts(new Set(validIds));
    setHashtags(campaign?.defaultHashtags ?? "");
  };

  const toggleAccount = (id: string) => {
    const next = new Set(selectedAccounts);
    if (next.has(id)) {
      if (next.size <= 1) return;
      next.delete(id);
    } else {
      next.add(id);
    }
    setSelectedAccounts(next);
  };

  const handleFileDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const droppedFile = e.dataTransfer.files[0];
    if (droppedFile?.type.startsWith("video/")) {
      setFile(droppedFile);
    } else {
      toast.error("Please drop a valid video file.");
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile?.type.startsWith("video/")) {
      setFile(selectedFile);
    } else {
      toast.error("Please select a valid video file.");
    }
  };

  const handleConfettiDone = useCallback(() => {
    setShowConfetti(false);
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // ─── Tutorial mode: create fake post ────────────────────────────────
    if (inTutorialMode) {
      try {
        setIsUploading(true);
        setUploadProgress(30);

        // Simulate a brief upload delay
        await new Promise((r) => setTimeout(r, 800));
        setUploadProgress(60);

        const res = await fetch("/api/tutorial/fake-post", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            caption: description,
            hashtags: hashtags.trim(),
            scheduledAt: new Date(scheduledAt).toISOString(),
          }),
        });

        if (!res.ok) {
          const d = await res.json();
          throw new Error(d.error || "Failed to create tutorial post");
        }

        setUploadProgress(100);
        setSuccess(true);
        setShowConfetti(true);
        markTutorialPostCreated();

        // Play celebration sounds
        playDing();
        setTimeout(() => playFanfare(), 300);

        // After success, advance tutorial and navigate to posts
        setTimeout(() => {
          advancePhase(); // Advance from create-post to posts phase
          router.push("/posts/create");
        }, 3000);
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : "An unexpected error occurred";
        toast.error(message);
      } finally {
        setIsUploading(false);
        setIsSubmitting(false);
      }
      return;
    }

    // ─── Normal mode ───────────────────────────────────────────────────
    if (uploadMode === "file" && !file) {
      return toast.error("Please select a video file.");
    }
    if (uploadMode === "drive" && !driveUrl.trim()) {
      return toast.error("Please enter a Google Drive link.");
    }
    if (!selectedCampaignId) return toast.error("Select a campaign.");
    if (selectedAccounts.size === 0) {
      return toast.error("Select at least one account.");
    }
    if (!scheduledAt) return toast.error("Please select a schedule time.");

    // datetime-local gives "YYYY-MM-DDTHH:mm" in local time — parse explicitly
    const scheduleDate = new Date(scheduledAt);
    if (isNaN(scheduleDate.getTime()) || scheduleDate <= new Date()) {
      return toast.error("Schedule time must be in the future.");
    }

    try {
      setIsUploading(true);
      setUploadProgress(10);

      let videoId: string;

      if (uploadMode === "drive") {
        // Simulate progress while waiting for server-side download + storage upload
        const progressInterval = setInterval(() => {
          setUploadProgress((prev) => Math.min(prev + 5, 85));
        }, 800);

        try {
          const driveRes = await fetch("/api/videos/from-drive", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ driveUrl }),
          });
          if (!driveRes.ok) {
            const d = await driveRes.json();
            throw new Error(d.error || "Failed to download from Google Drive");
          }
          ({ videoId } = await driveRes.json());
        } finally {
          clearInterval(progressInterval);
        }
      } else {
        const presignRes = await fetch("/api/videos/presign", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filename: file!.name,
            contentType: file!.type,
            sizeBytes: file!.size,
          }),
        });
        if (!presignRes.ok) {
          const d = await presignRes.json();
          throw new Error(d.error || "Failed to get upload URL");
        }
        const presignData = await presignRes.json();
        videoId = presignData.videoId;
        const uploadUrl = presignData.uploadUrl;

        setUploadProgress(20);

        // Use XMLHttpRequest for real upload progress tracking
        await new Promise<void>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open("PUT", uploadUrl);
          xhr.setRequestHeader("Content-Type", file!.type);
          xhr.upload.onprogress = (e) => {
            if (e.lengthComputable) {
              const pct = Math.round(20 + (e.loaded / e.total) * 65);
              setUploadProgress(pct);
            }
          };
          xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) resolve();
            else reject(new Error("Failed to upload video"));
          };
          xhr.onerror = () => reject(new Error("Upload failed — network error"));
          xhr.send(file);
        });
      }
      setUploadProgress(90);

      // Update upload counter in real-time
      setUploadLimit((prev) => prev ? { ...prev, today: prev.today + 1 } : prev);

      setIsSubmitting(true);

      const postRes = await fetch("/api/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoId,
          description,
          ...(hashtags.trim() ? { hashtags: hashtags.trim() } : {}),
          scheduledAt: scheduleDate.toISOString(),
          accountIds: Array.from(selectedAccounts),
          campaignId: selectedCampaignId,
          feedback: feedbackEnabled,
        }),
      });
      if (!postRes.ok) {
        const d = await postRes.json();
        throw new Error(d.error || "Failed to schedule post");
      }

      setUploadProgress(100);
      setSuccess(true);
      setShowConfetti(true);
      localStorage.removeItem(STORAGE_KEY);
      toast.success("Post scheduled successfully!");

      // Play celebration sounds
      playDing();
      setTimeout(() => playFanfare(), 300);

      // Refresh planner blocks after a short delay so the DB write is committed
      setTimeout(() => setPlannerKey((k) => k + 1), 1000);

      // Reset form after success so user can schedule another post
      setTimeout(() => {
        setSuccess(false);
        setUploadProgress(0);
        setIsUploading(false);
        setIsSubmitting(false);
        setFile(null);
        setVideoPreviewUrl(null);
        setDescription("");
        setHashtags("");
        setScheduledAt("");
      }, 3000);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "An unexpected error occurred";
      toast.error(message);
    } finally {
      setIsUploading(false);
      setIsSubmitting(false);
    }
  };

  // ─── Success screen ───────────────────────────────────────────────────────

  if (success) {
    return (
      <>
        <Confetti active={showConfetti} count={60} onComplete={handleConfettiDone} />
        <div className="flex min-h-[60vh] items-center justify-center p-4">
          <GlassCard
            glowColor="primary"
            className="p-12 text-center max-w-lg w-full flex flex-col items-center"
          >
            <motion.div
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              transition={{ type: "spring", bounce: 0.5 }}
              className="w-24 h-24 bg-gradient-to-br from-green-400 to-emerald-600 rounded-full flex items-center justify-center mb-6 shadow-[0_0_50px_rgba(52,211,153,0.5)]"
            >
              <CheckCircle2 className="w-12 h-12 text-white" />
            </motion.div>
            <motion.h2
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.3 }}
              className="text-3xl font-bold text-themed mb-2 tracking-tight"
            >
              Your post is locked in!
            </motion.h2>
            <motion.p
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.5 }}
              className="text-themed-muted mb-8"
            >
              Your video is queued up and ready to go live.
            </motion.p>
            <Spinner size="md" />
          </GlassCard>
        </div>
      </>
    );
  }

  // ─── Main form ─────────────────────────────────────────────────────────────

  return (
    <div className="max-w-7xl mx-auto space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-black dark:text-white">
            Post Planner
          </h1>
          <p className="mt-2 text-themed-muted">
            Plan your content calendar and schedule videos across platforms.
          </p>
        </div>

        {/* Daily upload counter */}
        {uploadLimit && (
          <div className="shrink-0 flex items-center gap-4 bg-black/5 dark:bg-white/5 border border-themed rounded-xl px-5 py-2">
            <span className="text-xs text-themed-muted whitespace-nowrap">Videos today</span>
            <div className="w-32 h-1 rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  uploadLimit.today >= uploadLimit.limit
                    ? "bg-red-500"
                    : uploadLimit.today >= uploadLimit.limit * 0.8
                      ? "bg-amber-500"
                      : "bg-blue-500"
                }`}
                style={{ width: `${Math.min(100, (uploadLimit.today / uploadLimit.limit) * 100)}%` }}
              />
            </div>
            <span className={`text-xs font-semibold tabular-nums ${uploadLimit.today >= uploadLimit.limit ? "text-red-500" : "text-themed"}`}>
              {uploadLimit.today}/{uploadLimit.limit}
            </span>
          </div>
        )}
      </div>

      {/* ─── Performance Graph ─────────────────────────────────────────── */}
      <PerformanceGraph />

      {/* ─── Post Planner (Notion-like blocks) — Pro only ──────────────── */}
      <div className="relative" data-tutorial="post-planner">
        {!isPro && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/60 dark:bg-black/40 rounded-xl backdrop-blur-[1px]">
            <a href="/pricing" className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-500 transition-colors">
              <Sparkles className="w-3 h-3" />
              Upgrade to Pro
            </a>
          </div>
        )}
        <div className={!isPro ? "pointer-events-none" : ""}>
          <PostPlanner
            refreshKey={plannerKey}
            onBlockClick={(campaignId, date, postId, slotIndex) => {
              setSlideoutCampaignId(campaignId);
              setSlideoutDate(date);
              setSlideoutPostId(postId);
              setSlideoutSlotIndex(slotIndex ?? 0);
              setSlideoutOpen(true);
            }}
          />
        </div>
      </div>

      {/* Planner Slideout */}
      {isPro && slideoutOpen && (() => {
        const campaign = slideoutCampaignId
          ? campaigns.find((c) => c.id === slideoutCampaignId)
          : null;
        return (
          <PlannerSlideout
            open={slideoutOpen}
            onClose={() => setSlideoutOpen(false)}
            campaignId={campaign?.id ?? ""}
            campaignName={campaign?.name ?? ""}
            campaignColor={campaign?.color ?? "#6366f1"}
            campaignDefaultHashtags={campaign?.defaultHashtags ?? undefined}
            campaignAccounts={(campaign?.connectedAccounts ?? []).map((a) => ({
              id: a.id,
              platform: a.platform,
              username: a.username,
              tokenExpiresAt: a.tokenExpiresAt,
            }))}
            campaignMessagingIntegrations={(campaign?.messagingIntegrations ?? []).map((m) => ({
              id: m.id,
              platform: m.platform,
              approvalRequired: m.approvalRequired,
            }))}
            campaigns={campaigns.map((c) => ({
              id: c.id,
              name: c.name,
              color: c.color ?? "#6366f1",
              defaultHashtags: c.defaultHashtags ?? undefined,
              connectedAccounts: (c.connectedAccounts ?? []).map((a) => ({
                id: a.id,
                platform: a.platform,
                username: a.username,
                tokenExpiresAt: a.tokenExpiresAt,
              })),
              messagingIntegrations: (c.messagingIntegrations ?? []).map((m) => ({
                id: m.id,
                platform: m.platform,
                approvalRequired: m.approvalRequired,
              })),
            }))}
            prefillDate={slideoutDate}
            existingPostId={slideoutPostId}
            slotIndex={slideoutSlotIndex}
            onPostCreated={() => {
              setSlideoutOpen(false);
              setPlannerKey((k) => k + 1);
            }}
          />
        );
      })()}

      {/* Batch Drive Upload Modal */}
      <BatchDriveModal
        open={batchModalOpen}
        onClose={() => setBatchModalOpen(false)}
        campaigns={campaigns.map((c) => ({
          id: c.id,
          name: c.name,
          color: c.color ?? "#6366f1",
          defaultHashtags: c.defaultHashtags ?? "",
          connectedAccounts: (c.connectedAccounts ?? []).map((a) => ({
            id: a.id,
            platform: a.platform,
            username: a.username,
            tokenExpiresAt: a.tokenExpiresAt,
          })),
          hasMessaging: (c.messagingIntegrations?.length ?? 0) > 0,
        }))}
        onBatchComplete={() => {
          setBatchModalOpen(false);
          setPlannerKey((k) => k + 1);
        }}
      />

      {/* ─── Divider: Manual Upload ─────────────────────────────────────── */}
      <div className="flex items-center gap-4" data-tutorial="manual-upload">
        <div className="flex-1 h-px bg-black/10 dark:bg-white/10" />
        <span className="text-sm font-medium text-themed-muted">Manual Upload</span>
        <div className="flex-1 h-px bg-black/10 dark:bg-white/10" />
      </div>

      {/* Batch Upload Button — Pro only */}
      <div className="relative flex justify-end">
        {!isPro && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/60 dark:bg-black/40 rounded-xl backdrop-blur-[1px]">
            <a href="/pricing" className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-500 transition-colors">
              <Sparkles className="w-3 h-3" />
              Upgrade to Pro
            </a>
          </div>
        )}
        <div className={!isPro ? "pointer-events-none" : ""}>
          <button
            type="button"
            data-tutorial="batch-upload-btn"
            onClick={() => setBatchModalOpen(true)}
            className="flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium bg-black/5 dark:bg-white/5 border border-themed text-themed-muted hover:text-themed hover:bg-black/10 dark:hover:bg-white/10 transition-all"
          >
            <FolderOpen className="w-4 h-4" />
            Batch Upload from Drive Folder
          </button>
        </div>
      </div>

      {feedbackEnabled && !hasMessagingConnected && selectedCampaignId && (
        <div className="flex items-center gap-2 px-4 py-3 rounded-xl border border-amber-500/20 bg-amber-500/5 text-amber-400 text-sm">
          <span className="inline-block w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
          Feedback is enabled but no Discord/Slack channel is connected to this campaign.{" "}
          <a href={`/campaigns/${selectedCampaignId}`} className="underline hover:text-amber-300">
            Connect one
          </a>
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="grid grid-cols-1 lg:grid-cols-12 gap-6"
      >
        {/* ─── LEFT: Video Upload + Preview ──────────────────────────────── */}
        <div className="lg:col-span-4 space-y-6" data-tutorial="post-video-upload">
          <GlassCard className="p-6">
            <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
              <VideoIcon className="w-5 h-5 text-blue-500" />
              Video Asset
            </h2>

            {/* Upload mode toggle — Drive tab is Pro only */}
            <div className="flex gap-2 mb-4">
              <button
                type="button"
                onClick={() => setUploadMode("file")}
                className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-sm font-medium transition-all ${
                  uploadMode === "file"
                    ? "bg-blue-600/20 border border-blue-600/40 text-blue-400"
                    : "bg-black/5 dark:bg-white/5 border border-themed text-themed-muted hover:bg-black/10 dark:hover:bg-white/10"
                }`}
              >
                <UploadCloud className="w-4 h-4" />
                File
              </button>
              <div className="relative flex-1">
                {!isPro && (
                  <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/60 dark:bg-black/40 rounded-xl backdrop-blur-[1px]">
                    <a href="/pricing" className="flex items-center gap-1 px-2 py-1 rounded-md bg-blue-600 text-white text-[10px] font-medium hover:bg-blue-500 transition-colors">
                      <Sparkles className="w-2.5 h-2.5" />
                      PRO
                    </a>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => isPro && setUploadMode("drive")}
                  className={`w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-sm font-medium transition-all ${
                    uploadMode === "drive"
                      ? "bg-blue-600/20 border border-blue-600/40 text-blue-400"
                      : "bg-black/5 dark:bg-white/5 border border-themed text-themed-muted hover:bg-black/10 dark:hover:bg-white/10"
                  } ${!isPro ? "pointer-events-none" : ""}`}
                >
                  <Link className="w-4 h-4" />
                  Drive
                </button>
              </div>
            </div>

            {uploadMode === "file" ? (
              <>
                {!file ? (
                  <div
                    className={`relative border-2 border-dashed rounded-2xl p-8 text-center transition-all cursor-pointer group ${
                      isDragging
                        ? "border-blue-500 bg-blue-600/10 scale-[1.02]"
                        : "border-black/20 dark:border-white/20 hover:bg-black/5 dark:hover:bg-white/5 hover:border-blue-500/50"
                    }`}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={handleFileDrop}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <input
                      type="file"
                      accept="video/*"
                      className="hidden"
                      ref={fileInputRef}
                      onChange={handleFileSelect}
                    />
                    <div className="absolute inset-0 bg-gradient-to-b from-blue-600/5 to-blue-500/5 opacity-0 group-hover:opacity-100 transition-opacity rounded-2xl pointer-events-none" />
                    <motion.div
                      animate={isDragging ? { scale: 1.1 } : { scale: 1 }}
                      className="mx-auto w-14 h-14 rounded-full bg-black/5 dark:bg-white/5 flex items-center justify-center mb-3"
                    >
                      <UploadCloud
                        className={`w-7 h-7 ${
                          isDragging
                            ? "text-blue-500"
                            : "text-themed-muted group-hover:text-blue-500"
                        }`}
                      />
                    </motion.div>
                    <p className="text-themed font-medium text-sm mb-1">
                      {isDragging
                        ? "Drop your video here"
                        : "Click or drag to upload"}
                    </p>
                    <p className="text-xs text-themed-dim">
                      MP4, MOV, WebM up to 500MB
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {/* Video preview */}
                    {videoPreviewUrl && (
                      <div className="rounded-xl bg-black mx-auto overflow-hidden" style={{ maxWidth: 220 }}>
                        <video
                          key={videoPreviewUrl}
                          className="w-full rounded-xl"
                          controls
                          playsInline
                          preload="auto"
                          {...(videoThumbUrl ? { poster: videoThumbUrl } : {})}
                        >
                          <source src={videoPreviewUrl} type={file?.type || "video/mp4"} />
                        </video>
                      </div>
                    )}

                    {/* File info */}
                    <div className="relative rounded-xl bg-black/5 dark:bg-black/40 border border-themed p-4 flex items-center gap-4">
                      <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-blue-700/30 to-blue-500/30 flex justify-center items-center border border-themed shrink-0">
                        <VideoIcon className="w-5 h-5 text-themed-muted" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm text-themed font-medium truncate">
                          {file.name}
                        </p>
                        <p className="text-xs text-themed-dim">
                          {(file.size / (1024 * 1024)).toFixed(2)} MB
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => !isUploading && setFile(null)}
                        disabled={isUploading}
                        className="p-1.5 rounded-full bg-themed-hover text-themed-dim hover:text-themed transition-colors disabled:opacity-50"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    {/* Upload progress */}
                    {isUploading && (
                      <div className="space-y-1.5">
                        <div className="h-1.5 w-full bg-black/10 dark:bg-white/10 rounded-full overflow-hidden">
                          <motion.div
                            className="h-full bg-gradient-to-r from-blue-600 to-cyan-500"
                            initial={{ width: 0 }}
                            animate={{ width: `${uploadProgress}%` }}
                          />
                        </div>
                        <p className="text-xs text-blue-400 font-medium text-right">
                          {uploadProgress}%
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="space-y-3">
                <Input
                  type="url"
                  placeholder="https://drive.google.com/file/d/..."
                  value={driveUrl}
                  onChange={(e) => setDriveUrl(e.target.value)}
                  className="w-full"
                />
                <p className="text-xs text-themed-dim">
                  Paste a Google Drive share link. File must be publicly
                  accessible.
                </p>
                {isUploading && (
                  <div className="space-y-1.5">
                    <div className="h-1.5 w-full bg-black/10 dark:bg-white/10 rounded-full overflow-hidden">
                      <motion.div
                        className="h-full bg-gradient-to-r from-blue-600 to-cyan-500"
                        initial={{ width: 0 }}
                        animate={{ width: `${uploadProgress}%` }}
                        transition={{ duration: 0.4, ease: "easeOut" }}
                      />
                    </div>
                    <p className="text-xs text-blue-400 font-medium text-right">
                      Downloading from Drive... {uploadProgress}%
                    </p>
                  </div>
                )}
              </div>
            )}
          </GlassCard>
        </div>

        {/* ─── CENTER: Description, Hashtags ──────────────────────────────── */}
        <div className="lg:col-span-4 space-y-6">
          <GlassCard className="p-6">
            <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-blue-500" />
              Post Details
            </h2>
            {inTutorialMode && (
              <div className="mb-4 px-3 py-2 rounded-lg bg-blue-600/10 border border-blue-600/20 text-xs text-blue-400">
                ✨ We&apos;ve pre-filled a sample caption. Feel free to edit it!
              </div>
            )}
            <div className="space-y-5">
              {/* Description */}
              <div data-tutorial="post-caption">
                <label className="block text-sm font-medium text-themed-muted mb-2">
                  Description
                </label>
                <textarea
                  className="w-full h-36 glass-input resize-none p-4 text-sm"
                  placeholder="Write an engaging caption..."
                  value={description}
                  onChange={(e) => {
                    if (e.target.value.length <= MAX_DESC_LENGTH) {
                      setDescription(e.target.value);
                    }
                  }}
                />
                <div
                  className={`text-right text-xs mt-1 ${
                    description.length > MAX_DESC_LENGTH * 0.9
                      ? "text-amber-400"
                      : "text-themed-dim"
                  }`}
                >
                  {description.length} / {MAX_DESC_LENGTH}
                </div>
              </div>

              {/* Hashtags */}
              <div data-tutorial="post-hashtags">
                <label className="block text-sm font-medium text-themed-muted mb-2 flex items-center gap-2">
                  <Hash className="w-4 h-4" />
                  Hashtags
                </label>
                <textarea
                  className="w-full h-20 glass-input resize-none p-4 text-sm"
                  placeholder="#brand #marketing #ugc"
                  value={hashtags}
                  onChange={(e) => {
                    const val = e.target.value;
                    const count = (val.match(/#\S+/g) ?? []).length;
                    if (count <= MAX_HASHTAGS) setHashtags(val);
                  }}
                  maxLength={2200}
                />
                <div className="flex justify-between text-xs mt-1">
                  <span className="text-themed-dim">
                    Appended to description at posting time
                  </span>
                  <span
                    className={
                      (hashtags.match(/#\S+/g) ?? []).length >= MAX_HASHTAGS
                        ? "text-amber-400"
                        : "text-themed-dim"
                    }
                  >
                    {(hashtags.match(/#\S+/g) ?? []).length} / {MAX_HASHTAGS}
                  </span>
                </div>
              </div>

            </div>
          </GlassCard>
        </div>

        {/* ─── RIGHT: Schedule, Campaign, Accounts, Submit ────────────────── */}
        <div className="lg:col-span-4 space-y-6">
          {/* Schedule Time */}
          {/* data-tutorial for schedule and campaign sections */}
          <GlassCard className="p-6" data-tutorial="post-schedule">
            <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
              <Clock className="w-5 h-5 text-blue-500" />
              Schedule Time
            </h2>
            <DateTimePicker
              value={scheduledAt}
              onChange={(val) => setScheduledAt(val)}
              min={getLocalNow()}
              className="w-full"
            />

            {/* Quick picks */}
            <div className="mt-3 flex flex-wrap gap-2">
              {getQuickSchedules().map((qs) => (
                <button
                  key={qs.label}
                  type="button"
                  onClick={() => setScheduledAt(qs.value)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                    scheduledAt === qs.value
                      ? "bg-blue-600/20 border border-blue-600/40 text-blue-400"
                      : "bg-black/5 dark:bg-white/5 border border-themed text-themed-muted hover:bg-black/10 dark:hover:bg-white/10"
                  }`}
                >
                  <Zap className="w-3 h-3" />
                  {qs.label}
                </button>
              ))}
            </div>
          </GlassCard>

          {/* Campaign */}
          <GlassCard className="p-6" data-tutorial="post-campaign-select">
            <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
              <Folders className="w-5 h-5 text-blue-500" />
              Campaign
            </h2>
            {campaigns.length === 0 ? (
              <p className="text-sm text-themed-muted bg-black/5 dark:bg-white/5 p-4 rounded-xl border border-themed">
                No campaigns found.{" "}
                <a
                  href="/campaigns"
                  className="text-blue-500 hover:text-blue-400"
                >
                  Create one first
                </a>
              </p>
            ) : (
              <div className="relative">
                <select
                  value={selectedCampaignId}
                  onChange={(e) => handleCampaignChange(e.target.value)}
                  className="w-full appearance-none bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 rounded-xl px-4 py-3 text-themed text-sm focus:outline-none transition-all"
                >
                  <option value="" className="bg-zinc-900">
                    Select a campaign...
                  </option>
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id} className="bg-zinc-900">
                      {c.name}
                    </option>
                  ))}
                </select>
                <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-themed-dim pointer-events-none" />
              </div>
            )}

            {/* Accounts */}
            {selectedCampaignId && (
              <div className="mt-4" data-tutorial="post-accounts">
                <p className="text-xs text-themed-dim mb-3">
                  Select accounts to post to
                </p>
                {campaignAccounts.length === 0 ? (
                  <div className="py-4 text-center border border-dashed border-themed rounded-xl">
                    <p className="text-sm text-themed-dim">
                      No connected accounts.
                    </p>
                    <a
                      href={`/campaigns/${selectedCampaignId}`}
                      className="text-xs text-blue-500 hover:text-blue-400 mt-1 inline-block"
                    >
                      Connect accounts
                    </a>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {campaignAccounts.map((acc) => (
                      <label
                        key={acc.id}
                        className={`flex items-center gap-3 p-3 rounded-xl border transition-all cursor-pointer ${
                          selectedAccounts.has(acc.id)
                            ? "bg-blue-600/20 border-blue-600/40"
                            : "bg-black/5 dark:bg-white/5 border-themed hover:border-black/20 dark:hover:border-white/20 hover:bg-black/10 dark:hover:bg-white/10"
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="hidden"
                          checked={selectedAccounts.has(acc.id)}
                          onChange={() => toggleAccount(acc.id)}
                        />
                        <div className="w-7 h-7 rounded-full bg-black/10 dark:bg-white/10 flex items-center justify-center shrink-0">
                          {acc.platform.toLowerCase() === "instagram" ? (
                            <Instagram className="w-3.5 h-3.5 text-blue-400" />
                          ) : (
                            <TikTokIcon className="w-3.5 h-3.5 fill-white" />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-themed truncate">
                            @{acc.username}
                          </p>
                          <p className="text-xs text-themed-dim capitalize">
                            {acc.platform}
                          </p>
                        </div>
                        {selectedAccounts.has(acc.id) && (
                          <CheckCircle2 className="w-4 h-4 text-blue-500 shrink-0" />
                        )}
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
          </GlassCard>

          {/* Feedback toggle */}
          {selectedCampaignId && (
            <GlassCard className="p-6">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-blue-600/10 flex items-center justify-center">
                    <MessageSquare className="w-4.5 h-4.5 text-blue-500" />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-themed">Feedback</p>
                    <p className="text-xs text-themed-dim">
                      Get approval via Discord/Slack before posting
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setFeedbackEnabled(!feedbackEnabled)}
                  className={`relative w-11 h-6 rounded-full transition-colors ${
                    feedbackEnabled
                      ? "bg-blue-600"
                      : "bg-black/10 dark:bg-white/10"
                  }`}
                >
                  <span
                    className={`absolute top-0.5 w-5 h-5 rounded-full transition-transform ${
                      feedbackEnabled
                        ? "bg-white translate-x-5.5"
                        : "bg-black/30 dark:bg-white/30 translate-x-0.5"
                    }`}
                  />
                </button>
              </div>
              {feedbackEnabled && !hasMessagingConnected && (
                <p className="mt-3 text-xs text-amber-400">
                  Connect a Discord or Slack channel in{" "}
                  <a href={`/campaigns/${selectedCampaignId}`} className="underline hover:text-amber-300">
                    campaign settings
                  </a>{" "}
                  to use feedback.
                </p>
              )}
            </GlassCard>
          )}

          {/* Submit button — desktop */}
          <div className="hidden lg:block" data-tutorial="post-submit">
            <Button
              type="submit"
              variant="primary"
              size="lg"
              className={`w-full group ${
                (inTutorialMode || isFormReady)
                  ? "shadow-xl shadow-blue-600/30 ring-1 ring-blue-500/30"
                  : ""
              }`}
              isLoading={isUploading || isSubmitting}
              disabled={inTutorialMode ? false : !isFormReady}
            >
              <Calendar className="mr-2 w-5 h-5" />
              {inTutorialMode
                ? "Schedule Post (Tutorial)"
                : feedbackEnabled
                ? "Submit for Approval"
                : "Schedule Post"}
              <UploadCloud className="ml-2 w-5 h-5 group-hover:-translate-y-1 transition-transform" />
            </Button>
          </div>
        </div>

        {/* ─── Mobile sticky submit button ────────────────────────────────── */}
        <div className="lg:hidden fixed bottom-0 left-0 right-0 p-4 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-xl border-t border-themed z-40">
          <Button
            type="submit"
            variant="primary"
            size="lg"
            className={`w-full group ${
              (inTutorialMode || isFormReady)
                ? "shadow-xl shadow-blue-600/30 ring-1 ring-blue-500/30"
                : ""
            }`}
            isLoading={isUploading || isSubmitting}
            disabled={inTutorialMode ? false : !isFormReady}
          >
            <Calendar className="mr-2 w-5 h-5" />
            {inTutorialMode
              ? "Schedule Post (Tutorial)"
              : feedbackEnabled
              ? "Submit for Approval"
              : "Schedule Post"}
            <UploadCloud className="ml-2 w-5 h-5 group-hover:-translate-y-1 transition-transform" />
          </Button>
        </div>

        {/* Spacer for mobile sticky button */}
        <div className="lg:hidden h-20" />
      </form>
    </div>
  );
}
