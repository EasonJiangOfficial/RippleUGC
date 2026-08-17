"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

import React, { useState, useCallback, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import {
  X,
  FolderSearch,
  CheckSquare,
  Square,
  Upload,
  Clock,
  ChevronDown,
  ChevronLeft,
  CheckCircle,
  AlertCircle,
  Film,
  Pencil,
  MessageSquare,

  Youtube,
  Video,
  Info,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Card } from "@/components/shadcn/card";
import { useToast } from "@/lib/toast-context";
import { DateTimePicker } from "@/components/ui/DateTimePicker";

/* ─── Types ──────────────────────────────────────────────────────────────────── */

interface DriveFile {
  readonly id: string;
  readonly name: string;
  readonly size: string;
  readonly mimeType: string;
}

interface ConnectedAccount {
  readonly id: string;
  readonly platform: string;
  readonly username: string;
  readonly tokenExpiresAt: string | null;
}

interface Campaign {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly defaultHashtags?: string | null;
  readonly connectedAccounts: readonly ConnectedAccount[];
}

interface UploadResult {
  readonly filename: string;
  readonly videoId: string;
  readonly postId: string;
  readonly status: "success" | "error";
  readonly error?: string;
}

interface ScheduleEntry {
  readonly fileId: string;
  readonly scheduledAt: string;
}

type TikTokPrivacyLevel =
  | "PUBLIC_TO_EVERYONE"
  | "MUTUAL_FOLLOW_FRIENDS"
  | "FOLLOWER_OF_CREATOR"
  | "SELF_ONLY";

interface TikTokSettings {
  privacyLevel: TikTokPrivacyLevel;
  allowComment: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  /** Master "Disclose commercial content" toggle. UI-only — when on, at
   *  least one of isBrandOrganic / isBrandedContent must be selected
   *  (mirrors TikTokPostSettings / isTikTokSettingsValid). Not sent on the
   *  wire — from-drive-batch only persists the two boolean disclosure flags. */
  disclosureEnabled: boolean;
  isBrandOrganic: boolean;
  isBrandedContent: boolean;
}

/**
 * Fresh-account defaults for the batch TikTok settings card. Privacy defaults
 * to Public — the common, zero-click intent (mirrors DEFAULT_TIKTOK_SETTINGS
 * in TikTokPostSettings); the user can still pick a narrower level. Seeded
 * into tiktokSettingsMap for every selected TikTok account (see the effect in
 * the component) so the pre-selected value is REAL state — submit validation
 * and the wire payload read the map, not the render fallback.
 */
const DEFAULT_BATCH_TIKTOK_SETTINGS: TikTokSettings = {
  privacyLevel: "PUBLIC_TO_EVERYONE",
  allowComment: true,
  allowDuet: false,
  allowStitch: false,
  disclosureEnabled: false,
  isBrandOrganic: false,
  isBrandedContent: false,
};

type YouTubePrivacy = "public" | "unlisted" | "private";

interface YouTubeSettings {
  title: string;
  privacy: YouTubePrivacy;
  categoryId: string;
  madeForKids: boolean | null; // null = not yet selected (required)
}

interface VideoMeta {
  description: string;
  hashtags: string;
}

type FileUploadStatus = "queued" | "uploading" | "success" | "error";

interface FileStatus {
  readonly status: FileUploadStatus;
  readonly error?: string;
}

interface BatchDriveModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly campaigns: readonly Campaign[];
  readonly onBatchComplete: () => void;
}

/* ─── localStorage persistence ───────────────────────────────────────────────── */

const STORAGE_KEY = "batch-drive-draft";

interface SavedDraft {
  folderUrl: string;
  files: DriveFile[];
  selectedFileIds: string[];
  campaignId: string;
  selectedAccountIds: string[];
  startDate: string;
  intervalHours: string;
  schedules: ScheduleEntry[];
  videoMetas: Record<string, VideoMeta>;
}

function saveDraft(state: SavedDraft): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch { /* quota exceeded — ignore */ }
}

function loadDraft(): SavedDraft | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as SavedDraft;
  } catch {
    return null;
  }
}

function clearDraft(): void {
  localStorage.removeItem(STORAGE_KEY);
}

/* ─── Helpers ────────────────────────────────────────────────────────────────── */

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function toDatetimeLocal(date: Date): string {
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Mirrors components/posts/TikTokPostSettings.tsx `isTikTokSettingsValid`.
 * A TikTok account's settings are submittable when:
 *   - a privacy level is selected, AND
 *   - branded content is not combined with SELF_ONLY (TikTok CSG Point 3), AND
 *   - if the disclosure toggle is on, at least one sub-option is checked.
 */
function isTikTokSettingsValid(s: TikTokSettings): boolean {
  if (!s.privacyLevel) return false;
  if (s.isBrandedContent && s.privacyLevel === "SELF_ONLY") return false;
  if (s.disclosureEnabled && !s.isBrandOrganic && !s.isBrandedContent) {
    return false;
  }
  return true;
}

/* ─── Status badge colors ────────────────────────────────────────────────────── */

function statusBorderClass(status: FileUploadStatus): string {
  switch (status) {
    case "queued": return "border-black/5 dark:border-black/5 dark:border-white/5";
    case "uploading": return "border-[color-mix(in_srgb,var(--link)_40%,transparent)]";
    case "success": return "border-[var(--color-success)]/40";
    case "error": return "border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)]";
  }
}

function statusBgClass(status: FileUploadStatus): string {
  switch (status) {
    case "queued": return "";
    case "uploading": return "bg-[color-mix(in_srgb,var(--link)_5%,transparent)]";
    case "success": return "bg-[var(--color-success)]/5";
    case "error": return "bg-[var(--danger-fill)]/5";
  }
}

/* ─── Component ──────────────────────────────────────────────────────────────── */

export function BatchDriveModal({ open, onClose, campaigns, onBatchComplete }: BatchDriveModalProps) {
  const { success, error: showError } = useToast();

  // Step 1: folder scan
  const [folderUrl, setFolderUrl] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState("");
  const [files, setFiles] = useState<readonly DriveFile[]>([]);

  // Step 2: config
  const [selectedFileIds, setSelectedFileIds] = useState<ReadonlySet<string>>(new Set());
  const [campaignId, setCampaignId] = useState("");
  const [selectedAccountIds, setSelectedAccountIds] = useState<ReadonlySet<string>>(new Set());
  const [startDate, setStartDate] = useState("");
  const [intervalHours, setIntervalHours] = useState("2");
  const [schedules, setSchedules] = useState<readonly ScheduleEntry[]>([]);

  // Per-video captions & hashtags
  const [videoMetas, setVideoMetas] = useState<Record<string, VideoMeta>>({});

  // Detail view: which file is being edited (null = list view)
  const [editingFileId, setEditingFileId] = useState<string | null>(null);

  // Per-account YouTube settings (keyed by connectedAccountId)
  // One set of settings applies to all posts in this batch for each account.
  const [youtubeSettingsMap, setYoutubeSettingsMap] = useState<Record<string, YouTubeSettings>>({});

  // Per-account TikTok settings (keyed by connectedAccountId)
  const [tiktokSettingsMap, setTiktokSettingsMap] = useState<Record<string, TikTokSettings>>({});

  // Step 3: upload progress — per-file status tracking
  const [uploading, setUploading] = useState(false);
  const [fileStatuses, setFileStatuses] = useState<Record<string, FileStatus>>({});
  const [uploadedCount, setUploadedCount] = useState(0);
  const [totalToUpload, setTotalToUpload] = useState(0);
  const [results, setResults] = useState<readonly UploadResult[]>([]);

  // Track if we loaded from draft to avoid re-loading
  const draftLoadedRef = useRef(false);

  // Load draft on first open
  useEffect(() => {
    if (open && !draftLoadedRef.current) {
      draftLoadedRef.current = true;
      const draft = loadDraft();
      if (draft && draft.files.length > 0) {
        setFolderUrl(draft.folderUrl);
        setFiles(draft.files);
        setSelectedFileIds(new Set(draft.selectedFileIds));
        setCampaignId(draft.campaignId);
        setSelectedAccountIds(new Set(draft.selectedAccountIds));
        setStartDate(draft.startDate);
        setIntervalHours(draft.intervalHours);
        setSchedules(draft.schedules);
        setVideoMetas(draft.videoMetas);
      }
    }
    if (!open) {
      draftLoadedRef.current = false;
    }
  }, [open]);

  // Save draft on close (if there are files and no results yet)
  const handleClose = useCallback(() => {
    if (files.length > 0 && results.length === 0) {
      saveDraft({
        folderUrl,
        files: files as DriveFile[],
        selectedFileIds: Array.from(selectedFileIds),
        campaignId,
        selectedAccountIds: Array.from(selectedAccountIds),
        startDate,
        intervalHours,
        schedules: schedules as ScheduleEntry[],
        videoMetas,
      });
    }
    setEditingFileId(null);
    onClose();
  }, [files, results, folderUrl, selectedFileIds, campaignId, selectedAccountIds, startDate, intervalHours, schedules, videoMetas, onClose]);

  // Prevent body scroll when open
  useEffect(() => {
    if (open) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "unset";
    }
    return () => {
      document.body.style.overflow = "unset";
    };
  }, [open]);

  /* ── Derived ────────────────────────────────────────────────────────────────── */

  const selectedCampaign = campaigns.find((c) => c.id === campaignId);
  const availableAccounts = selectedCampaign?.connectedAccounts ?? [];

  // Accounts that are selected AND belong to a platform requiring extra settings
  const selectedYouTubeAccounts = availableAccounts.filter(
    (a) => selectedAccountIds.has(a.id) && a.platform === "YOUTUBE",
  );
  const selectedTikTokAccounts = availableAccounts.filter(
    (a) => selectedAccountIds.has(a.id) && a.platform === "TIKTOK",
  );
  const hasYouTube = selectedYouTubeAccounts.length > 0;
  const hasTikTok = selectedTikTokAccounts.length > 0;

  // Seed defaults (privacy = Public) for newly selected TikTok accounts so
  // the pre-selected value is REAL state — handleSubmit's validation and the
  // wire payload read tiktokSettingsMap, not the render fallback. Keyed on a
  // stable id string (the filtered array is a fresh identity every render)
  // and returns the same reference when nothing is missing, so this never
  // loops. Never overwrites settings the user already touched.
  const selectedTikTokIdsKey = selectedTikTokAccounts
    .map((a) => a.id)
    .join(",");
  useEffect(() => {
    if (!selectedTikTokIdsKey) return;
    setTiktokSettingsMap((prev) => {
      const missing = selectedTikTokIdsKey
        .split(",")
        .filter((id) => !prev[id]);
      if (missing.length === 0) return prev;
      const next = { ...prev };
      for (const id of missing) {
        next[id] = { ...DEFAULT_BATCH_TIKTOK_SETTINGS };
      }
      return next;
    });
  }, [selectedTikTokIdsKey]);

  /* ── Per-video meta helpers ─────────────────────────────────────────────────── */

  const getVideoMeta = useCallback((fileId: string): VideoMeta => {
    if (videoMetas[fileId]) return videoMetas[fileId];
    return {
      description: "",
      hashtags: selectedCampaign?.defaultHashtags ?? "",
    };
  }, [videoMetas, selectedCampaign]);

  const setVideoMetaFn = useCallback((fileId: string, updates: Partial<VideoMeta>) => {
    setVideoMetas((prev) => ({
      ...prev,
      [fileId]: { ...getVideoMeta(fileId), ...updates },
    }));
  }, [getVideoMeta]);

  // When the campaign changes, refresh each video's hashtags to the new
  // campaign's defaults — but only for videos the user hasn't customized.
  // "Not customized" = empty description AND hashtags still equal to either
  // empty or the PREVIOUS campaign's defaults (tracked below). The previous
  // code compared hashtags to a campaign *id*, which never matched, so
  // switching campaigns silently kept the old campaign's hashtags.
  const prevCampaignIdRef = useRef(campaignId);
  const prevDefaultHashtagsRef = useRef(selectedCampaign?.defaultHashtags ?? "");
  useEffect(() => {
    if (campaignId !== prevCampaignIdRef.current) {
      prevCampaignIdRef.current = campaignId;
      const campaign = campaigns.find((c) => c.id === campaignId);
      const defaults = campaign?.defaultHashtags ?? "";
      const prevDefaults = prevDefaultHashtagsRef.current;
      prevDefaultHashtagsRef.current = defaults;
      setVideoMetas((prev) => {
        const next = { ...prev };
        for (const file of files) {
          const entry = next[file.id];
          const isUntouched =
            !entry ||
            (entry.description === "" &&
              (entry.hashtags === "" || entry.hashtags === prevDefaults));
          if (isUntouched) {
            next[file.id] = { description: "", hashtags: defaults };
          }
        }
        return next;
      });
    }
  }, [campaignId, campaigns, files, selectedCampaign]);

  /* ── Handlers ───────────────────────────────────────────────────────────────── */

  const handleScan = useCallback(async () => {
    setScanError("");
    setScanning(true);
    setFiles([]);
    setSelectedFileIds(new Set());
    setSchedules([]);
    setVideoMetas({});
    setFileStatuses({});
    setResults([]);

    try {
      const res = await fetch("/api/videos/from-drive-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folderUrl }),
      });

      let data: Record<string, unknown>;
      try {
        data = await res.json();
      } catch {
        setScanError(`Server returned an invalid response (HTTP ${res.status}). Check server logs.`);
        return;
      }

      if (!res.ok) {
        const errMsg =
          typeof data.error === "string"
            ? data.error
            : typeof data.error === "object" && data.error !== null
              ? JSON.stringify(data.error)
              : `Failed to scan folder (HTTP ${res.status})`;
        setScanError(errMsg);
        return;
      }

      const scannedFiles = (data.files ?? []) as DriveFile[];
      setFiles(scannedFiles);

      if (scannedFiles.length === 0) {
        setScanError(
          "No video files found in this folder. Make sure the folder is publicly shared (\"Anyone with the link\") and contains video files (mp4, mov, etc.)."
        );
        return;
      }

      // Select all by default
      setSelectedFileIds(new Set(scannedFiles.map((f) => f.id)));

      // Initialize metas with campaign defaults
      const defaults = selectedCampaign?.defaultHashtags ?? "";
      const metas: Record<string, VideoMeta> = {};
      for (const f of scannedFiles) {
        metas[f.id] = { description: "", hashtags: defaults };
      }
      setVideoMetas(metas);
    } catch (err) {
      console.error("[BatchDriveModal] scan error:", err);
      setScanError("Network error: could not reach the server. Please try again.");
    } finally {
      setScanning(false);
    }
  }, [folderUrl, selectedCampaign]);

  const toggleFile = useCallback((fileId: string) => {
    setSelectedFileIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) {
        next.delete(fileId);
      } else {
        next.add(fileId);
      }
      return next;
    });
  }, []);

  const toggleAllFiles = useCallback(() => {
    setSelectedFileIds((prev) => {
      if (prev.size === files.length) {
        return new Set();
      }
      return new Set(files.map((f) => f.id));
    });
  }, [files]);

  const toggleAccount = useCallback((accountId: string) => {
    setSelectedAccountIds((prev) => {
      const next = new Set(prev);
      if (next.has(accountId)) {
        next.delete(accountId);
      } else {
        next.add(accountId);
      }
      return next;
    });
  }, []);

  const handleAutoFillSchedules = useCallback(() => {
    if (!startDate) return;

    const start = new Date(startDate);
    const interval = parseFloat(intervalHours) || 2;
    const selectedFiles = files.filter((f) => selectedFileIds.has(f.id));

    const newSchedules = selectedFiles.map((f, i) => {
      const scheduled = new Date(start.getTime() + i * interval * 60 * 60 * 1000);
      return { fileId: f.id, scheduledAt: scheduled.toISOString() };
    });

    setSchedules(newSchedules);
  }, [startDate, intervalHours, files, selectedFileIds]);

  const updateSchedule = useCallback((fileId: string, datetimeLocal: string) => {
    const isoDate = new Date(datetimeLocal).toISOString();
    setSchedules((prev) => {
      const existing = prev.find((s) => s.fileId === fileId);
      if (existing) {
        return prev.map((s) => (s.fileId === fileId ? { ...s, scheduledAt: isoDate } : s));
      }
      return [...prev, { fileId, scheduledAt: isoDate }];
    });
  }, []);

  /* ── Sequential per-file upload ──────────────────────────────────────────────── */

  const handleSubmit = useCallback(async () => {
    if (selectedFileIds.size === 0) {
      showError("Select at least one video.");
      return;
    }
    if (!campaignId) {
      showError("Select a campaign.");
      return;
    }
    if (selectedAccountIds.size === 0) {
      showError("Select at least one account.");
      return;
    }

    const selectedFiles = files.filter((f) => selectedFileIds.has(f.id));
    const missingSchedule = selectedFiles.find((f) => !schedules.find((s) => s.fileId === f.id));
    if (missingSchedule) {
      showError(`Missing schedule for "${missingSchedule.name}". Use "Auto-fill schedules" or set individual times.`);
      return;
    }

    // Validate per-platform settings before uploading
    for (const a of selectedYouTubeAccounts) {
      const s = youtubeSettingsMap[a.id];
      if (!s || !s.title.trim() || s.madeForKids === null) {
        showError(`YouTube @${a.username} requires a title, visibility, and made-for-kids choice. Fill in the YouTube settings below.`);
        return;
      }
    }
    for (const a of selectedTikTokAccounts) {
      const s = tiktokSettingsMap[a.id];
      if (!s || !s.privacyLevel) {
        showError(`TikTok @${a.username} requires a privacy level. Fill in the TikTok settings below.`);
        return;
      }
      if (s.isBrandedContent && s.privacyLevel === "SELF_ONLY") {
        showError(`TikTok @${a.username}: branded content can't be set to "Only me". Choose a public visibility or turn off branded content.`);
        return;
      }
      if (s.disclosureEnabled && !s.isBrandOrganic && !s.isBrandedContent) {
        showError(`TikTok @${a.username}: indicate whether your content promotes your own brand, a third party, or both.`);
        return;
      }
    }

    setUploading(true);
    setResults([]);
    setUploadedCount(0);
    setTotalToUpload(selectedFiles.length);

    // Initialize all files as queued
    const initialStatuses: Record<string, FileStatus> = {};
    for (const f of selectedFiles) {
      initialStatuses[f.id] = { status: "queued" };
    }
    setFileStatuses(initialStatuses);

    const allResults: UploadResult[] = [];

    // Upload one file at a time for real-time progress
    for (let i = 0; i < selectedFiles.length; i++) {
      const file = selectedFiles[i];
      const schedule = schedules.find((s) => s.fileId === file.id)!;
      const meta = getVideoMeta(file.id);

      // Mark as uploading
      setFileStatuses((prev) => ({
        ...prev,
        [file.id]: { status: "uploading" },
      }));

      try {
        // Build per-platform settings for the accounts selected for this file.
        // All files in a batch share the same account selection, so the
        // settings map is the same for every file.
        const youtubePayload = selectedYouTubeAccounts.length > 0
          ? Object.fromEntries(
              selectedYouTubeAccounts
                .filter((a) => youtubeSettingsMap[a.id])
                .map((a) => [a.id, youtubeSettingsMap[a.id]!]),
            )
          : undefined;
        const tiktokPayload = selectedTikTokAccounts.length > 0
          ? Object.fromEntries(
              selectedTikTokAccounts
                .filter((a) => tiktokSettingsMap[a.id])
                .map((a) => {
                  // The from-drive-batch schema persists only the two boolean
                  // disclosure flags — `disclosureEnabled` is a UI-only master
                  // toggle, so strip it from the wire payload.
                  const { disclosureEnabled: _drop, ...wire } = tiktokSettingsMap[a.id]!;
                  return [a.id, wire];
                }),
            )
          : undefined;

        const res = await fetch("/api/videos/from-drive-batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            files: [{
              driveFileId: file.id,
              filename: file.name,
              description: meta.description,
              hashtags: meta.hashtags,
              scheduledAt: schedule.scheduledAt,
              campaignId,
              accountIds: Array.from(selectedAccountIds),
              ...(youtubePayload ? { youtubeSettings: youtubePayload } : {}),
              ...(tiktokPayload ? { tiktokSettings: tiktokPayload } : {}),
            }],
          }),
        });

        const data = await res.json();

        if (!res.ok) {
          const errMsg = typeof data.error === "string" ? data.error : "Upload failed";
          setFileStatuses((prev) => ({
            ...prev,
            [file.id]: { status: "error", error: errMsg },
          }));
          allResults.push({
            filename: file.name,
            videoId: "",
            postId: "",
            status: "error",
            error: errMsg,
          });
        } else {
          const result = (data.results as UploadResult[])[0];
          setFileStatuses((prev) => ({
            ...prev,
            [file.id]: result.status === "success"
              ? { status: "success" }
              : { status: "error", error: result.error },
          }));
          allResults.push(result);
        }
      } catch {
        setFileStatuses((prev) => ({
          ...prev,
          [file.id]: { status: "error", error: "Network error" },
        }));
        allResults.push({
          filename: file.name,
          videoId: "",
          postId: "",
          status: "error",
          error: "Network error",
        });
      }

      setUploadedCount(i + 1);
    }

    setResults(allResults);

    const successCount = allResults.filter((r) => r.status === "success").length;
    const failCount = allResults.filter((r) => r.status === "error").length;

    if (successCount > 0) {
      clearDraft();
      success(`${successCount} video(s) scheduled successfully${failCount > 0 ? `, ${failCount} failed` : ""}.`);

      onBatchComplete();
    } else {
      showError("All uploads failed. Check the errors below.");
    }

    setUploading(false);
  }, [files, selectedFileIds, campaignId, selectedAccountIds, schedules, videoMetas, getVideoMeta, folderUrl, showError, success, onBatchComplete, selectedYouTubeAccounts, selectedTikTokAccounts, youtubeSettingsMap, tiktokSettingsMap]);

  /* ── Render ─────────────────────────────────────────────────────────────────── */

  const hasFiles = files.length > 0;
  const hasResults = results.length > 0;
  const editingFile = editingFileId ? files.find((f) => f.id === editingFileId) : null;
  const editingMeta = editingFileId ? getVideoMeta(editingFileId) : null;
  const progressPercent = totalToUpload > 0 ? Math.round((uploadedCount / totalToUpload) * 100) : 0;

  if (typeof document === "undefined") return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto">
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={handleClose}
            className="fixed inset-0 bg-black/70 backdrop-blur-sm"
          />

          {/* Content */}
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 30 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 30 }}
            transition={{ type: "spring", duration: 0.5, bounce: 0.25 }}
            className="relative z-10 w-full max-w-4xl mx-4 my-8"
          >
            <Card className="p-0 overflow-hidden">
              {/* Header */}
              <div className="flex items-center justify-between p-6 border-b border-black/10 dark:border-white/10">
                <div className="flex items-center gap-3">
                  {editingFile ? (
                    <button
                      onClick={() => setEditingFileId(null)}
                      className="flex items-center justify-center w-10 h-10 rounded-xl bg-black/5 dark:bg-black/10 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/20 transition-colors"
                    >
                      <ChevronLeft className="w-5 h-5 text-themed" />
                    </button>
                  ) : (
                    <div className="flex items-center justify-center w-10 h-10 rounded-xl bg-[color-mix(in_srgb,var(--link)_20%,transparent)]">
                      <Upload className="w-5 h-5 text-[var(--link)]" />
                    </div>
                  )}
                  <div>
                    <h2 className="text-xl font-semibold text-themed">
                      {editingFile ? editingFile.name : "Batch Upload from Google Drive"}
                    </h2>
                    <p className="text-sm text-themed-muted">
                      {editingFile ? "Edit caption & hashtags for this video" : "Import and schedule multiple videos at once"}
                    </p>
                  </div>
                </div>
                <button
                  onClick={handleClose}
                  className="rounded-full p-2 text-themed-muted bg-themed-hover hover:text-themed transition-colors"
                >
                  <X size={20} />
                </button>
              </div>

              {/* ─── Detail view: per-video caption/hashtag editing ──────────── */}
              {editingFile && editingMeta ? (
                <div className="p-6 space-y-5">
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-themed">Caption</label>
                    <textarea
                      value={editingMeta.description}
                      onChange={(e) => setVideoMetaFn(editingFileId!, { description: e.target.value })}
                      placeholder="Write an engaging caption for this video..."
                      rows={4}
                      maxLength={2200}
                      className="glass-input w-full px-4 py-3 text-sm resize-none"
                    />
                    <p className="text-xs text-themed-muted text-right">
                      {editingMeta.description.length} / 2200
                    </p>
                  </div>

                  <div className="space-y-2">
                    <label className="text-sm font-medium text-themed">Hashtags</label>
                    <input
                      type="text"
                      value={editingMeta.hashtags}
                      onChange={(e) => setVideoMetaFn(editingFileId!, { hashtags: e.target.value })}
                      placeholder="#brand #marketing #ugc"
                      className="glass-input w-full h-12 px-4 text-sm"
                    />
                    <p className="text-xs text-themed-muted">
                      {(editingMeta.hashtags.match(/#\S+/g) ?? []).length} / 5 hashtags
                    </p>
                  </div>

                  <div className="flex justify-end pt-2 border-t border-black/10 dark:border-white/10">
                    <Button onClick={() => setEditingFileId(null)}>
                      <ChevronLeft size={16} />
                      Back to all videos
                    </Button>
                  </div>
                </div>
              ) : (
                /* ─── List view ──────────────────────────────────────────────── */
                <div className="p-6 space-y-6">
                  {/* ─── Step 1: Folder Input ─────────────────────────────────── */}
                  <div className="space-y-3">
                    <label className="text-sm font-medium text-themed">Google Drive Folder Link</label>
                    <p className="flex items-start gap-1.5 text-xs text-themed-dim leading-relaxed">
                      <Info className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-[var(--link)]" />
                      <span>
                        Tip: name each Drive file after its caption. You can set
                        each video&apos;s caption below, and in Drive Auto-Post
                        the file name becomes the caption automatically.
                      </span>
                    </p>
                    <div className="flex gap-3">
                      <div className="flex-1">
                        <Input
                          icon={FolderSearch}
                          placeholder="https://drive.google.com/drive/folders/..."
                          value={folderUrl}
                          onChange={(e) => setFolderUrl(e.target.value)}
                          disabled={scanning || uploading}
                        />
                      </div>
                      <Button
                        onClick={handleScan}
                        disabled={!folderUrl.trim() || scanning || uploading}
                        isLoading={scanning}
                      >
                        {scanning ? "Scanning..." : "Scan Folder"}
                      </Button>
                    </div>
                    {scanError && (
                      <motion.p
                        initial={{ opacity: 0, y: -5 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="text-sm text-[var(--color-danger)] flex items-center gap-1.5"
                      >
                        <AlertCircle size={14} />
                        {scanError}
                      </motion.p>
                    )}
                  </div>

                  {/* ─── Scanning spinner ──────────────────────────────────── */}
                  {scanning && (
                    <div className="flex flex-col items-center justify-center py-12 gap-3">
                      <RippleLoader variant="inline" />
                      <p className="text-sm text-themed-muted">Scanning folder for videos...</p>
                    </div>
                  )}

                  {/* ─── Step 2: Video List + Config ──────────────────────── */}
                  {hasFiles && !scanning && (
                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="space-y-6"
                    >
                      {/* Campaign selector */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="space-y-2">
                          <label className="text-sm font-medium text-themed">Campaign</label>
                          <div className="relative">
                            <Select value={campaignId || "__empty__"} onValueChange={(v) => {
                                setCampaignId(v);
                                setSelectedAccountIds(new Set());
                              }} disabled={uploading}>
                              <SelectTrigger className="glass-input w-full h-12 px-4 pr-10 text-sm appearance-none cursor-pointer">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>

                              <SelectItem value="__empty__">Select a campaign...</SelectItem>
                              {campaigns.map((c) => (
                                <SelectItem key={c.id} value={c.id}>
                                  {c.name}
                                </SelectItem>
                              ))}
                                                          </SelectContent>
                            </Select>
                            <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-themed-muted pointer-events-none" />
                          </div>
                        </div>

                        {/* Accounts */}
                        {selectedCampaign && (
                          <div className="space-y-2">
                            <label className="text-sm font-medium text-themed">Post to accounts</label>
                            <div className="flex flex-wrap gap-2">
                              {availableAccounts.map((account) => {
                                const isSelected = selectedAccountIds.has(account.id);
                                return (
                                  <button
                                    key={account.id}
                                    onClick={() => toggleAccount(account.id)}
                                    disabled={uploading}
                                    className={`inline-flex items-center gap-2 px-3 py-2 rounded-xl border text-sm transition-all ${
                                      isSelected
                                        ? "border-[var(--link)]/50 bg-[color-mix(in_srgb,var(--link)_20%,transparent)] text-[var(--link)]"
                                        : "border-black/10 dark:border-white/10 bg-black/5 dark:bg-black/5 dark:bg-white/5 text-themed-muted hover:border-black/20 dark:hover:border-white/20"
                                    }`}
                                  >
                                    {isSelected ? <CheckSquare size={14} /> : <Square size={14} />}
                                    <span className="capitalize">{account.platform.toLowerCase()}</span>
                                    <span className={isSelected ? "text-[var(--link)]" : "text-themed-muted"}>@{account.username}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Batch scheduling */}
                      <div className="space-y-3">
                        <label className="text-sm font-medium text-themed">Batch Scheduling</label>
                        <div className="flex flex-wrap items-end gap-3">
                          <div className="space-y-1">
                            <span className="text-xs text-themed-muted">Start date/time</span>
                            <DateTimePicker
                              value={startDate}
                              onChange={setStartDate}
                              disabled={uploading}
                              className="w-56"
                            />
                          </div>
                          <div className="space-y-1">
                            <span className="text-xs text-themed-muted">Interval (hours)</span>
                            <Input
                              type="number"
                              icon={Clock}
                              min="0.5"
                              step="0.5"
                              value={intervalHours}
                              onChange={(e) => setIntervalHours(e.target.value)}
                              disabled={uploading}
                              className="w-36"
                            />
                          </div>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={handleAutoFillSchedules}
                            disabled={!startDate || uploading}
                          >
                            Auto-fill schedules
                          </Button>
                        </div>
                      </div>

                      {/* ─── YouTube settings (shown when a YouTube account is selected) ── */}
                      {hasYouTube && !uploading && (
                        <motion.div
                          initial={{ opacity: 0, y: 5 }}
                          animate={{ opacity: 1, y: 0 }}
                          className="space-y-3 p-4 rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] bg-[var(--danger-fill)]/5"
                        >
                          <div className="flex items-center gap-2 text-sm font-medium text-themed">
                            <Youtube size={16} className="text-[var(--color-danger)]" />
                            YouTube Settings
                            <span className="text-xs text-themed-muted font-normal">(required for each YouTube account)</span>
                          </div>
                          {selectedYouTubeAccounts.map((account) => {
                            const s = youtubeSettingsMap[account.id] ?? { title: "", privacy: "public" as YouTubePrivacy, categoryId: "24", madeForKids: null };
                            const update = (patch: Partial<YouTubeSettings>) =>
                              setYoutubeSettingsMap((prev) => ({ ...prev, [account.id]: { ...s, ...patch } }));
                            return (
                              <div key={account.id} className="space-y-3 pt-3 border-t border-black/10 dark:border-white/10 first:border-t-0 first:pt-0">
                                <p className="text-xs text-themed-muted font-medium">@{account.username}</p>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                  <div className="space-y-1">
                                    <label className="text-xs text-themed-muted">Title <span className="text-[var(--color-danger)]">*</span></label>
                                    <input
                                      type="text"
                                      value={s.title}
                                      onChange={(e) => update({ title: e.target.value })}
                                      placeholder="Video title (required)"
                                      maxLength={100}
                                      className="glass-input w-full h-10 px-3 text-sm"
                                    />
                                  </div>
                                  <div className="space-y-1">
                                    <label className="text-xs text-themed-muted">Visibility</label>
                                    <div className="relative">
                                      <Select value={s.privacy || "__empty__"} onValueChange={(v) => update({ privacy: v as YouTubePrivacy })}>
                                        <SelectTrigger className="glass-input w-full h-10 px-3 pr-8 text-sm appearance-none cursor-pointer">
                                          <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>

                                        <SelectItem value="public">Public</SelectItem>
                                        <SelectItem value="unlisted">Unlisted</SelectItem>
                                        <SelectItem value="private">Private</SelectItem>
                                                                              </SelectContent>
                                      </Select>
                                      <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-themed-muted pointer-events-none" />
                                    </div>
                                  </div>
                                </div>
                                <div className="space-y-1">
                                  <label className="text-xs text-themed-muted">Made for Kids <span className="text-[var(--color-danger)]">*</span></label>
                                  <div className="flex gap-3">
                                    <button
                                      onClick={() => update({ madeForKids: false })}
                                      className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-xl border text-sm transition-all ${
                                        s.madeForKids === false
                                          ? "border-[var(--color-success)]/50 bg-[color-mix(in_srgb,var(--color-success)_20%,transparent)] text-[var(--color-success)]"
                                          : "border-black/10 dark:border-white/10 bg-black/5 dark:bg-black/5 dark:bg-white/5 text-themed-muted"
                                      }`}
                                    >
                                      {s.madeForKids === false ? <CheckSquare size={14} /> : <Square size={14} />}
                                      Not for kids
                                    </button>
                                    <button
                                      onClick={() => update({ madeForKids: true })}
                                      className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-xl border text-sm transition-all ${
                                        s.madeForKids === true
                                          ? "border-[var(--link)]/50 bg-[color-mix(in_srgb,var(--link)_20%,transparent)] text-[var(--link)]"
                                          : "border-black/10 dark:border-white/10 bg-black/5 dark:bg-black/5 dark:bg-white/5 text-themed-muted"
                                      }`}
                                    >
                                      {s.madeForKids === true ? <CheckSquare size={14} /> : <Square size={14} />}
                                      Made for kids
                                    </button>
                                  </div>
                                  {s.madeForKids === null && (
                                    <p className="text-xs text-[var(--color-danger)]">Required by COPPA. Select one.</p>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </motion.div>
                      )}

                      {/* ─── TikTok settings (shown when a TikTok account is selected) ─── */}
                      {hasTikTok && !uploading && (
                        <motion.div
                          initial={{ opacity: 0, y: 5 }}
                          animate={{ opacity: 1, y: 0 }}
                          className="space-y-3 p-4 rounded-xl border border-[color-mix(in_srgb,var(--link)_20%,transparent)] bg-[color-mix(in_srgb,var(--link)_5%,transparent)]"
                        >
                          <div className="flex items-center gap-2 text-sm font-medium text-themed">
                            <Video size={16} className="text-[var(--link)]" />
                            TikTok Settings
                            <span className="text-xs text-themed-muted font-normal">(required for each TikTok account)</span>
                          </div>
                          {selectedTikTokAccounts.map((account) => {
                            // First-paint fallback only — the seeding effect
                            // above writes these defaults into the map.
                            const s =
                              tiktokSettingsMap[account.id] ??
                              DEFAULT_BATCH_TIKTOK_SETTINGS;
                            const update = (patch: Partial<TikTokSettings>) =>
                              setTiktokSettingsMap((prev) => ({ ...prev, [account.id]: { ...s, ...patch } }));
                            // CSG Point 3: branded content cannot be SELF_ONLY.
                            const brandedBlocksPrivate = s.isBrandedContent;
                            const disclosureNeedsSelection =
                              s.disclosureEnabled && !s.isBrandOrganic && !s.isBrandedContent;
                            return (
                              <div key={account.id} className="space-y-3 pt-3 border-t border-black/10 dark:border-white/10 first:border-t-0 first:pt-0">
                                <p className="text-xs text-themed-muted font-medium">@{account.username}</p>
                                <div className="space-y-1">
                                  <label className="text-xs text-themed-muted">Who can view <span className="text-[var(--color-danger)]">*</span></label>
                                  <div className="relative">
                                    <Select value={s.privacyLevel || "__empty__"} onValueChange={(v) => update({ privacyLevel: v as TikTokPrivacyLevel })}>
                                      <SelectTrigger className="glass-input w-full h-10 px-3 pr-8 text-sm appearance-none cursor-pointer">
                                        <SelectValue />
                                      </SelectTrigger>
                                      <SelectContent>

                                      <SelectItem value="__empty__">Select privacy...</SelectItem>
                                      <SelectItem value="PUBLIC_TO_EVERYONE">Everyone</SelectItem>
                                      <SelectItem value="MUTUAL_FOLLOW_FRIENDS">Friends</SelectItem>
                                      <SelectItem value="FOLLOWER_OF_CREATOR">Followers</SelectItem>
                                      <SelectItem value="SELF_ONLY" disabled={brandedBlocksPrivate}>
                                        Only me{brandedBlocksPrivate ? " (branded content can't be private)" : ""}
                                      </SelectItem>
                                                                          </SelectContent>
                                    </Select>
                                    <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-themed-muted pointer-events-none" />
                                  </div>
                                  {!s.privacyLevel && (
                                    <p className="text-xs text-[var(--color-danger)]">Required by TikTok. Select one.</p>
                                  )}
                                  {brandedBlocksPrivate && (
                                    <p className="text-xs text-themed-muted">Branded content visibility can&apos;t be set to private.</p>
                                  )}
                                </div>
                                <div className="space-y-1">
                                  <label className="text-xs text-themed-muted">Allow interactions</label>
                                  <div className="flex flex-wrap gap-2">
                                    {(
                                      [
                                        { key: "allowComment", label: "Comments" },
                                        { key: "allowDuet", label: "Duet" },
                                        { key: "allowStitch", label: "Stitch" },
                                      ] as const
                                    ).map(({ key, label }) => (
                                      <button
                                        key={key}
                                        onClick={() => update({ [key]: !s[key] })}
                                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs transition-all ${
                                          s[key]
                                            ? "border-[var(--link)]/50 bg-[color-mix(in_srgb,var(--link)_20%,transparent)] text-[var(--link)]"
                                            : "border-black/10 dark:border-white/10 bg-black/5 dark:bg-black/5 dark:bg-white/5 text-themed-muted"
                                        }`}
                                      >
                                        {s[key] ? <CheckSquare size={12} /> : <Square size={12} />}
                                        {label}
                                      </button>
                                    ))}
                                  </div>
                                </div>

                                {/* Commercial content disclosure (CSG Point 3) —
                                    default OFF. Mirrors TikTokPostSettings. */}
                                <div className="space-y-1">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      update(
                                        s.disclosureEnabled
                                          // Turning disclosure off clears both sub-options.
                                          ? { disclosureEnabled: false, isBrandOrganic: false, isBrandedContent: false }
                                          : { disclosureEnabled: true },
                                      )
                                    }
                                    className="flex items-start gap-2 text-left"
                                  >
                                    <span className="shrink-0 mt-0.5 text-themed-muted">
                                      {s.disclosureEnabled ? (
                                        <CheckSquare size={16} className="text-[var(--link)]" />
                                      ) : (
                                        <Square size={16} />
                                      )}
                                    </span>
                                    <span className="flex-1">
                                      <span className="block text-xs font-medium text-themed">Disclose commercial content</span>
                                      <span className="block text-xs text-themed-muted">
                                        Turn on if this video promotes goods or services in exchange for something of value, or promotes your own business.
                                      </span>
                                    </span>
                                  </button>

                                  {s.disclosureEnabled && (
                                    <div className="mt-1 ml-6 space-y-2 border-l-2 border-black/10 dark:border-white/10 pl-3">
                                      <button
                                        type="button"
                                        onClick={() => update({ isBrandOrganic: !s.isBrandOrganic })}
                                        className="flex items-start gap-2 text-left"
                                      >
                                        <span className="shrink-0 mt-0.5 text-themed-muted">
                                          {s.isBrandOrganic ? (
                                            <CheckSquare size={14} className="text-[var(--link)]" />
                                          ) : (
                                            <Square size={14} />
                                          )}
                                        </span>
                                        <span className="flex-1">
                                          <span className="block text-xs text-themed">Your brand</span>
                                          <span className="block text-xs text-themed-muted">
                                            Promoting yourself or your own business. Labeled as &quot;Promotional content&quot;.
                                          </span>
                                        </span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const next = !s.isBrandedContent;
                                          // Branded content can't be SELF_ONLY — clear an
                                          // already-private privacy choice when enabling it.
                                          if (next && s.privacyLevel === "SELF_ONLY") {
                                            update({ isBrandedContent: true, privacyLevel: "" as TikTokPrivacyLevel });
                                          } else {
                                            update({ isBrandedContent: next });
                                          }
                                        }}
                                        className="flex items-start gap-2 text-left"
                                      >
                                        <span className="shrink-0 mt-0.5 text-themed-muted">
                                          {s.isBrandedContent ? (
                                            <CheckSquare size={14} className="text-[var(--link)]" />
                                          ) : (
                                            <Square size={14} />
                                          )}
                                        </span>
                                        <span className="flex-1">
                                          <span className="block text-xs text-themed">Branded content</span>
                                          <span className="block text-xs text-themed-muted">
                                            Promoting another brand or third party in exchange for something of value. Labeled as &quot;Paid partnership&quot;.
                                          </span>
                                        </span>
                                      </button>
                                      {disclosureNeedsSelection && (
                                        <p className="text-xs text-[var(--color-warning)]">
                                          Indicate whether your content promotes yourself, a third party, or both.
                                        </p>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </motion.div>
                      )}

                      {/* Overall progress bar (during upload) */}
                      {uploading && (
                        <motion.div
                          initial={{ opacity: 0, y: -5 }}
                          animate={{ opacity: 1, y: 0 }}
                          className="space-y-2"
                        >
                          <div className="flex items-center justify-between text-sm">
                            <span className="text-themed-muted">
                              Uploading {uploadedCount}/{totalToUpload} videos...
                            </span>
                            <span className="text-themed font-medium">{progressPercent}%</span>
                          </div>
                          <div className="h-2 rounded-full bg-black/10 dark:bg-black/10 dark:bg-white/10 overflow-hidden">
                            <motion.div
                              className="h-full rounded-full bg-[var(--accent-fill)] dark:bg-[var(--accent-fill)]"
                              initial={{ width: 0 }}
                              animate={{ width: `${progressPercent}%` }}
                              transition={{ duration: 0.3 }}
                            />
                          </div>
                        </motion.div>
                      )}

                      {/* Video list */}
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <label className="text-sm font-medium text-themed">
                            Videos ({selectedFileIds.size}/{files.length} selected)
                          </label>
                          <button
                            onClick={toggleAllFiles}
                            disabled={uploading}
                            className="text-xs text-[var(--link)] hover:text-[var(--link)] dark:hover:text-[var(--loud-link)] transition-colors"
                          >
                            {selectedFileIds.size === files.length ? "Deselect all" : "Select all"}
                          </button>
                        </div>

                        <div className="space-y-1 max-h-80 overflow-y-auto rounded-xl border border-black/10 dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.02]">
                          {files.map((file) => {
                            const isSelected = selectedFileIds.has(file.id);
                            const schedule = schedules.find((s) => s.fileId === file.id);
                            const fileStatus = fileStatuses[file.id];
                            const meta = getVideoMeta(file.id);
                            const hasCustomMeta = meta.description.length > 0 || (meta.hashtags !== (selectedCampaign?.defaultHashtags ?? ""));

                            return (
                              <div
                                key={file.id}
                                className={`flex items-center gap-3 px-4 py-3 border-b last:border-b-0 transition-all duration-300 ${
                                  fileStatus
                                    ? `${statusBorderClass(fileStatus.status)} ${statusBgClass(fileStatus.status)}`
                                    : `border-black/5 dark:border-black/5 dark:border-white/5 ${isSelected ? "bg-[color-mix(in_srgb,var(--link)_5%,transparent)]" : ""}`
                                } ${fileStatus?.status === "uploading" ? "animate-pulse" : ""}`}
                              >
                                {/* Status indicator or checkbox */}
                                {fileStatus ? (
                                  <div className="shrink-0 w-[18px] flex items-center justify-center">
                                    {fileStatus.status === "queued" && (
                                      <div className="w-2.5 h-2.5 rounded-full bg-[var(--border-strong)]" />
                                    )}
                                    {fileStatus.status === "uploading" && (
                                      <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={18} />
                                    )}
                                    {fileStatus.status === "success" && (
                                      <CheckCircle size={18} className="text-[var(--color-success)]" />
                                    )}
                                    {fileStatus.status === "error" && (
                                      <AlertCircle size={18} className="text-[var(--color-danger)]" />
                                    )}
                                  </div>
                                ) : (
                                  <button
                                    onClick={() => toggleFile(file.id)}
                                    disabled={uploading}
                                    className="shrink-0 text-themed-muted hover:text-themed transition-colors"
                                  >
                                    {isSelected ? (
                                      <CheckSquare size={18} className="text-[var(--link)]" />
                                    ) : (
                                      <Square size={18} />
                                    )}
                                  </button>
                                )}

                                {/* File info */}
                                <Film size={16} className="shrink-0 text-themed-muted" />
                                <div className="flex-1 min-w-0">
                                  <p className="text-sm text-themed truncate">{file.name}</p>
                                  <p className="text-xs text-themed-muted">
                                    {formatBytes(parseInt(file.size, 10))} &middot; {file.mimeType}
                                    {hasCustomMeta && !fileStatus && (
                                      <span className="ml-2 text-[var(--link)]">
                                        &middot; custom caption
                                      </span>
                                    )}
                                    {fileStatus?.status === "error" && fileStatus.error && (
                                      <span className="ml-2 text-[var(--color-danger)]">
                                        &middot; {fileStatus.error}
                                      </span>
                                    )}
                                  </p>
                                </div>

                                {/* Edit caption button (only when not uploading) */}
                                {isSelected && !fileStatus && (
                                  <button
                                    onClick={() => setEditingFileId(file.id)}
                                    disabled={uploading}
                                    className="shrink-0 p-1.5 rounded-lg text-themed-muted hover:text-themed hover:bg-black/5 dark:hover:bg-black/10 dark:bg-white/10 transition-colors"
                                    title="Edit caption & hashtags"
                                  >
                                    <Pencil size={14} />
                                  </button>
                                )}

                                {/* Schedule picker (only when not uploading) */}
                                {isSelected && !fileStatus && (
                                  <div className="shrink-0">
                                    <DateTimePicker
                                      value={schedule ? toDatetimeLocal(new Date(schedule.scheduledAt)) : ""}
                                      onChange={(val) => updateSchedule(file.id, val)}
                                      disabled={uploading}
                                      size="sm"
                                      className="w-48"
                                    />
                                  </div>
                                )}

                                {/* Schedule display (during/after upload) */}
                                {fileStatus && schedule && (
                                  <span className="shrink-0 text-xs text-themed-muted">
                                    {new Date(schedule.scheduledAt).toLocaleString("en-US", {
                                      month: "short",
                                      day: "numeric",
                                      hour: "numeric",
                                      minute: "2-digit",
                                    })}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {/* Upload results summary */}
                      {hasResults && !uploading && (
                        <motion.div
                          initial={{ opacity: 0, y: 5 }}
                          animate={{ opacity: 1, y: 0 }}
                          className="rounded-xl border border-black/10 dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.02] p-4 space-y-2"
                        >
                          <p className="text-sm font-medium text-themed">
                            Upload Complete: {results.filter((r) => r.status === "success").length} succeeded
                            {results.some((r) => r.status === "error") && `, ${results.filter((r) => r.status === "error").length} failed`}
                          </p>
                        </motion.div>
                      )}

                      {/* Submit */}
                      <div className="flex items-center justify-between pt-2 border-t border-black/10 dark:border-white/10">
                        <p className="text-sm text-themed-muted">
                          {uploading
                            ? `Uploading ${uploadedCount}/${totalToUpload}...`
                            : hasResults
                              ? "Upload complete"
                              : `${selectedFileIds.size} video(s) will be uploaded and scheduled`
                          }
                        </p>
                        <div className="flex gap-3">
                          <Button variant="ghost" onClick={handleClose} disabled={uploading}>
                            {hasResults ? "Close" : "Cancel"}
                          </Button>
                          {!hasResults && (
                            <Button
                              onClick={handleSubmit}
                              disabled={uploading || selectedFileIds.size === 0}
                            >
                              {uploading ? (
                                <>
                                  <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
                                  Uploading {uploadedCount}/{totalToUpload}...
                                </>
                              ) : (
                                `Upload & Schedule ${selectedFileIds.size > 0 ? `(${selectedFileIds.size})` : "All"}`
                              )}
                            </Button>
                          )}
                        </div>
                      </div>
                    </motion.div>
                  )}
                </div>
              )}
            </Card>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
