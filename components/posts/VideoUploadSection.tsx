"use client";

import { useState, useRef, useEffect } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Input } from "@/components/ui/Input";
import { useToast } from "@/lib/toast-context";
import { motion, AnimatePresence } from "framer-motion";
import {
  UploadCloud,
  Link,
  X,
  Video as VideoIcon,
} from "lucide-react";

function UploadSuccessCheck() {
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.5 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0 }}
      transition={{ type: "spring", stiffness: 300, damping: 20 }}
      className="fixed inset-0 z-50 flex items-center justify-center pointer-events-none"
    >
      <motion.div
        initial={{ scale: 0 }}
        animate={{ scale: 1 }}
        transition={{ type: "spring", stiffness: 400, damping: 15, delay: 0.1 }}
        className="w-20 h-20 rounded-full bg-emerald-500/20 flex items-center justify-center"
      >
        <motion.svg
          viewBox="0 0 24 24"
          className="w-10 h-10 text-emerald-500"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <motion.path
            d="M5 13l4 4L19 7"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.4, delay: 0.2, ease: "easeOut" }}
          />
        </motion.svg>
      </motion.div>
    </motion.div>
  );
}

interface VideoUploadSectionProps {
  onVideoReady: (videoId: string) => void;
  compact?: boolean;
  className?: string;
}

export function VideoUploadSection({
  onVideoReady,
  compact = false,
  className,
}: VideoUploadSectionProps) {
  const toast = useToast();

  const [uploadMode, setUploadMode] = useState<"file" | "drive">("file");
  const [file, setFile] = useState<File | null>(null);
  const [driveUrl, setDriveUrl] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [videoPreviewUrl, setVideoPreviewUrl] = useState<string | null>(null);
  const [showUploadSuccess, setShowUploadSuccess] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Video preview URL ──────────────────────────────────────────────────────

  useEffect(() => {
    if (file) {
      const url = URL.createObjectURL(file);
      setVideoPreviewUrl(url);
      return () => URL.revokeObjectURL(url);
    }
    setVideoPreviewUrl(null);
  }, [file]);

  // ── Handlers ───────────────────────────────────────────────────────────────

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

  const handleUpload = async () => {
    if (uploadMode === "file" && !file) {
      toast.error("Please select a video file.");
      return;
    }
    if (uploadMode === "drive" && !driveUrl.trim()) {
      toast.error("Please enter a Google Drive link.");
      return;
    }

    try {
      setIsUploading(true);
      setUploadProgress(10);

      let videoId: string;

      if (uploadMode === "drive") {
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

        setUploadProgress(40);

        const uploadRes = await fetch(uploadUrl, {
          method: "PUT",
          headers: { "Content-Type": file!.type },
          body: file,
        });
        if (!uploadRes.ok) throw new Error("Failed to upload video");
      }

      setUploadProgress(100);
      setShowUploadSuccess(true);
      setTimeout(() => setShowUploadSuccess(false), 1200);

      // Generate JPEG thumbnail from the video and upload it
      if (file) {
        try {
          const vid = document.createElement("video");
          vid.muted = true;
          vid.playsInline = true;
          vid.preload = "auto";
          const blobUrl = URL.createObjectURL(file);
          vid.src = blobUrl;
          await new Promise<void>((resolve) => {
            vid.onloadeddata = () => resolve();
            vid.onerror = () => resolve(); // Don't block on failure
            setTimeout(resolve, 5000); // Timeout after 5s
          });
          if (vid.videoWidth > 0) {
            const canvas = document.createElement("canvas");
            canvas.width = Math.min(vid.videoWidth, 480);
            canvas.height = Math.round(canvas.width * (vid.videoHeight / vid.videoWidth));
            const ctx = canvas.getContext("2d");
            if (ctx) {
              ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
              const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.7));
              if (blob) {
                const fd = new FormData();
                fd.append("thumb", blob, "thumb.jpg");
                fetch(`/api/videos/${videoId}/thumb`, { method: "POST", body: fd }).catch(() => {});
              }
            }
          }
          URL.revokeObjectURL(blobUrl);
        } catch { /* thumbnail generation is best-effort */ }
      }

      onVideoReady(videoId);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "An unexpected error occurred";
      toast.error(message);
    } finally {
      setIsUploading(false);
      setUploadProgress(0);
    }
  };

  // ── Auto-upload when file is selected or drive URL is ready ────────────────

  useEffect(() => {
    if (file && !isUploading) {
      handleUpload();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  // ── Render ─────────────────────────────────────────────────────────────────

  const content = (
    <div className={className}>
      <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
        <VideoIcon className="w-5 h-5 text-blue-500" />
        Video Asset
      </h2>

      {/* Upload mode toggle */}
      <div className="flex gap-2 mb-4">
        <button
          type="button"
          onClick={() => setUploadMode("file")}
          className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-sm font-medium transition-all ${
            uploadMode === "file"
              ? "bg-blue-600/20 border border-blue-600/40 text-blue-400"
              : "surface-secondary border border-themed text-themed-muted hover:bg-black/10 dark:hover:bg-white/10"
          }`}
        >
          <UploadCloud className="w-4 h-4" />
          File
        </button>
        <button
          type="button"
          onClick={() => setUploadMode("drive")}
          className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-sm font-medium transition-all ${
            uploadMode === "drive"
              ? "bg-blue-600/20 border border-blue-600/40 text-blue-400"
              : "surface-secondary border border-themed text-themed-muted hover:bg-black/10 dark:hover:bg-white/10"
          }`}
        >
          <Link className="w-4 h-4" />
          Drive
        </button>
      </div>

      {uploadMode === "file" ? (
        <>
          {!file ? (
            <div
              className={`relative border-2 border-dashed rounded-2xl text-center transition-all cursor-pointer group ${
                compact ? "p-4" : "p-8"
              } ${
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
                className={`mx-auto rounded-full surface-secondary flex items-center justify-center mb-3 ${
                  compact ? "w-10 h-10" : "w-14 h-14"
                }`}
              >
                <UploadCloud
                  className={`${compact ? "w-5 h-5" : "w-7 h-7"} ${
                    isDragging
                      ? "text-blue-500"
                      : "text-themed-muted group-hover:text-blue-500"
                  }`}
                />
              </motion.div>
              <p className="text-themed font-medium text-sm mb-1">
                {isDragging ? "Drop your video here" : "Click or drag to upload"}
              </p>
              <p className="text-xs text-themed-dim">
                MP4, MOV, WebM up to 500MB
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Video preview */}
              {videoPreviewUrl && (
                <div
                  className={`relative rounded-xl overflow-hidden bg-black aspect-[9/16] mx-auto ${
                    compact ? "max-h-[200px]" : "max-h-[300px]"
                  }`}
                >
                  <video
                    src={videoPreviewUrl}
                    className="w-full h-full object-contain"
                    controls
                    muted
                  />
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
          <div className="flex gap-2">
            <Input
              type="url"
              placeholder="https://drive.google.com/file/d/..."
              value={driveUrl}
              onChange={(e) => setDriveUrl(e.target.value)}
              className="w-full"
            />
            <button
              type="button"
              onClick={handleUpload}
              disabled={isUploading || !driveUrl.trim()}
              className="shrink-0 px-4 py-2 rounded-xl bg-blue-600/20 border border-blue-600/40 text-blue-400 text-sm font-medium hover:bg-blue-600/30 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <UploadCloud className="w-4 h-4" />
            </button>
          </div>
          <p className="text-xs text-themed-dim">
            Paste a Google Drive share link. File must be publicly accessible.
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

      <AnimatePresence>
        {showUploadSuccess && <UploadSuccessCheck />}
      </AnimatePresence>
    </div>
  );

  if (compact) {
    return content;
  }

  return (
    <GlassCard className="p-6">
      {content}
    </GlassCard>
  );
}
