"use client";

import { useState } from "react";
import {
  Instagram,
  Eye,
  Heart,
  MessageCircle,
  ExternalLink,
  Play,
  FileText,
  Copy,
  Check,
  Loader2,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { useToast } from "@/lib/toast-context";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";

dayjs.extend(relativeTime);

function TikTokIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 448 512" fill="currentColor" className={className}>
      <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
    </svg>
  );
}

function fmtCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

interface InspirationCardProps {
  id: string;
  campaignId: string;
  thumbnailUrl: string | null;
  platform: "INSTAGRAM" | "TIKTOK";
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: string;
  caption: string | null;
  postUrl: string;
  /** Pre-loaded transcript from the server (cached in DB) */
  cachedTranscript?: string | null;
}

export function InspirationCard({
  id,
  thumbnailUrl,
  platform,
  viewCount,
  likeCount,
  commentCount,
  postedAt,
  caption,
  postUrl,
  cachedTranscript,
}: InspirationCardProps) {
  const toast = useToast();

  // Transcript state
  const [expanded, setExpanded] = useState(false);
  const [transcript, setTranscript] = useState<string | null>(
    cachedTranscript ?? null,
  );
  const [transcribing, setTranscribing] = useState(false);
  const [copied, setCopied] = useState(false);

  const handleGetTranscript = async (e: React.MouseEvent) => {
    e.stopPropagation();

    // If we already have the transcript, just toggle visibility
    if (transcript) {
      setExpanded((prev) => !prev);
      return;
    }

    setExpanded(true);
    setTranscribing(true);

    try {
      const res = await fetch("/api/transcribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoUrl: postUrl,
          videoId: id,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        toast.error(
          `Failed to get transcript: ${data.error ?? "Unknown error"}`,
        );
        setExpanded(false);
        return;
      }

      setTranscript(data.transcript);
      toast.success("Transcript retrieved successfully");
    } catch {
      toast.error("Failed to get transcript: Network error");
      setExpanded(false);
    } finally {
      setTranscribing(false);
    }
  };

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!transcript) return;

    try {
      await navigator.clipboard.writeText(transcript);
      setCopied(true);
      toast.success("Transcript copied to clipboard");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Failed to copy transcript");
    }
  };

  return (
    <div className="rounded-xl bg-black/5 dark:bg-white/5 border border-black/8 dark:border-white/8 hover:border-blue-600/30 dark:hover:border-blue-600/30 transition-colors group">
      {/* Main card row */}
      <div className="flex gap-4 p-4">
        {/* Thumbnail with play button overlay */}
        <a
          href={postUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="shrink-0 w-16 h-28 rounded-lg overflow-hidden bg-black/10 dark:bg-white/5 relative"
        >
          {thumbnailUrl ? (
            <img
              src={thumbnailUrl}
              alt={caption ?? "Video thumbnail"}
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-black/5 dark:bg-white/5 border border-themed">
              <Eye className="w-5 h-5 text-blue-500/70" />
            </div>
          )}
          <div className="absolute inset-0 flex items-center justify-center bg-black/20 opacity-0 group-hover:opacity-100 transition-opacity">
            <div className="w-8 h-8 rounded-full bg-white/90 flex items-center justify-center shadow-lg">
              <Play
                className="w-4 h-4 text-gray-900 ml-0.5"
                fill="currentColor"
              />
            </div>
          </div>
        </a>

        {/* Content */}
        <div className="flex-1 min-w-0">
          {/* Caption + external link */}
          <div className="flex items-start justify-between gap-2 mb-2">
            <p className="text-themed text-sm leading-relaxed line-clamp-2">
              {caption || (
                <span className="text-themed-dim italic">No caption</span>
              )}
            </p>
            <a
              href={postUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 mt-0.5"
              onClick={(e) => e.stopPropagation()}
            >
              <ExternalLink className="w-3.5 h-3.5 text-themed-dim opacity-0 group-hover:opacity-100 transition-opacity hover:text-blue-400" />
            </a>
          </div>

          {/* Platform + date */}
          <div className="flex items-center gap-3 mb-2 flex-wrap">
            <div className="flex items-center gap-1 text-xs text-themed-muted">
              {platform === "INSTAGRAM" ? (
                <Instagram className="w-3.5 h-3.5 text-blue-400" />
              ) : (
                <TikTokIcon className="w-3 h-3 text-themed-muted" />
              )}
              <span>
                {platform === "INSTAGRAM" ? "Instagram" : "TikTok"}
              </span>
            </div>
            <span className="text-[10px] text-themed-dim">
              {dayjs(postedAt).fromNow()}
            </span>
          </div>

          {/* Metrics */}
          <div className="flex items-center gap-3 text-xs text-themed-muted">
            {viewCount > 0 && (
              <span className="flex items-center gap-1">
                <Eye className="w-3 h-3" />
                {fmtCount(viewCount)}
              </span>
            )}
            <span className="flex items-center gap-1">
              <Heart className="w-3 h-3" />
              {fmtCount(likeCount)}
            </span>
            <span className="flex items-center gap-1">
              <MessageCircle className="w-3 h-3" />
              {fmtCount(commentCount)}
            </span>
          </div>

          {/* Get Transcript button */}
          <button
            onClick={handleGetTranscript}
            disabled={transcribing}
            className="mt-2 flex items-center gap-1.5 text-xs font-medium text-blue-500 hover:text-blue-400 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {transcribing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <FileText className="w-3.5 h-3.5" />
            )}
            {transcript
              ? expanded
                ? "Hide Transcript"
                : "Show Transcript"
              : "Get Transcript"}
            {transcript &&
              (expanded ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              ))}
          </button>
        </div>
      </div>

      {/* Transcript progress bar (during loading) */}
      {transcribing && (
        <div className="px-4 pb-3">
          <div className="w-full h-1.5 bg-black/10 dark:bg-white/10 rounded-full overflow-hidden">
            <div className="h-full bg-blue-500 rounded-full animate-[transcribe-progress_2s_ease-in-out_infinite]" />
          </div>
          <p className="text-[10px] text-themed-dim mt-1.5">
            Transcribing audio... This may take a moment.
          </p>
          <style jsx>{`
            @keyframes transcribe-progress {
              0% {
                width: 0%;
              }
              50% {
                width: 70%;
              }
              100% {
                width: 100%;
              }
            }
          `}</style>
        </div>
      )}

      {/* Transcript content */}
      {expanded && transcript && !transcribing && (
        <div className="px-4 pb-4 border-t border-black/5 dark:border-white/5">
          <div className="flex items-center justify-between mt-3 mb-2">
            <span className="text-xs font-medium text-themed-muted uppercase tracking-wider">
              Transcript
            </span>
            <button
              onClick={handleCopy}
              className="flex items-center gap-1 text-xs font-medium text-blue-500 hover:text-blue-400 transition-colors"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  Copy
                </>
              )}
            </button>
          </div>
          <div className="max-h-48 overflow-y-auto rounded-lg bg-black/5 dark:bg-white/5 p-3 text-xs text-themed leading-relaxed whitespace-pre-wrap">
            {transcript}
          </div>
        </div>
      )}
    </div>
  );
}
