"use client";

import { useState, useEffect, useCallback } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { motion, AnimatePresence } from "framer-motion";
import {
  ChevronDown,
  ChevronRight,
  Download,
  File as FileIcon,
  Image,
  Video,
  FileText,
  ClipboardList,
} from "lucide-react";

interface DocumentItem {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  category: string;
  createdAt: string;
  downloadUrl: string;
}

const CATEGORY_LABELS: Record<string, string> = {
  GENERAL: "General",
  BRAND_GUIDELINES: "Brand Guidelines",
  VIDEO_GUIDELINES: "Video Guidelines",
  WARMUP: "Warmup Process",
  CONTACT: "Contact Info",
};

function getCategoryColor(cat: string): string {
  switch (cat) {
    case "BRAND_GUIDELINES": return "bg-[color-mix(in_srgb,var(--link)_20%,transparent)] text-[var(--link)]";
    case "VIDEO_GUIDELINES": return "bg-[color-mix(in_srgb,var(--link)_20%,transparent)] text-[var(--link)] dark:text-[var(--loud-link)]";
    case "WARMUP": return "bg-[color-mix(in_srgb,var(--color-warning)_20%,transparent)] text-[var(--color-warning)]";
    case "CONTACT": return "bg-[color-mix(in_srgb,var(--color-success)_20%,transparent)] text-[var(--color-success)]";
    default: return "surface-secondary text-themed-muted";
  }
}

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(1)} KB`;
  return `${bytes} B`;
}

function getFileIcon(mimeType: string) {
  if (mimeType.startsWith("image/")) return Image;
  if (mimeType.startsWith("video/")) return Video;
  if (mimeType.includes("pdf") || mimeType.includes("word") || mimeType.includes("presentation"))
    return FileText;
  return FileIcon;
}

interface DocumentListProps {
  campaignId: string;
}

export function DocumentList({ campaignId }: DocumentListProps) {
  const storageKey = `docs-dismissed-${campaignId}`;
  const [expanded, setExpanded] = useState(() => {
    if (typeof window === "undefined") return true;
    return localStorage.getItem(storageKey) !== "true";
  });
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchDocuments = useCallback(async () => {
    const res = await fetch(`/api/campaigns/${campaignId}/documents`);
    if (res.ok) {
      const data = await res.json();
      setDocuments(data);
    }
    setLoading(false);
  }, [campaignId]);

  useEffect(() => {
    fetchDocuments();
  }, [fetchDocuments]);

  const toggleExpanded = () => {
    const next = !expanded;
    setExpanded(next);
    localStorage.setItem(storageKey, next ? "false" : "true");
  };

  if (loading) return null;
  if (documents.length === 0) return null;

  return (
    <GlassCard className="p-4">
      <button
        onClick={toggleExpanded}
        className="flex items-center gap-2 w-full text-left"
      >
        {expanded ? (
          <ChevronDown className="w-4 h-4 text-themed-dim" />
        ) : (
          <ChevronRight className="w-4 h-4 text-themed-dim" />
        )}
        <ClipboardList className="w-4 h-4 text-[var(--link)]" />
        <span className="text-sm font-medium text-themed-muted">
          Onboarding Documents
        </span>
        <span className="text-xs text-themed-dim ml-auto">
          {documents.length} file{documents.length !== 1 ? "s" : ""}
        </span>
      </button>

      <AnimatePresence>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: "spring", stiffness: 300, damping: 30 }}
            className="overflow-hidden"
          >
            <div className="mt-3 space-y-2">
              {documents.map((doc) => {
                const Icon = getFileIcon(doc.mimeType);
                return (
                  <div
                    key={doc.id}
                    className="flex items-center gap-3 p-2.5 rounded-lg bg-black/5 dark:bg-black/5 dark:bg-white/5"
                  >
                    <Icon className="w-4 h-4 text-themed-dim shrink-0" />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-themed truncate">{doc.filename}</p>
                      <p className="text-xs text-themed-dim">{formatBytes(doc.sizeBytes)}</p>
                    </div>
                    <span
                      className={`text-xs px-2 py-0.5 rounded-full shrink-0 ${getCategoryColor(
                        doc.category
                      )}`}
                    >
                      {CATEGORY_LABELS[doc.category] ?? doc.category}
                    </span>
                    <a
                      href={doc.downloadUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="p-1.5 rounded-lg hover:bg-black/10 dark:bg-white/10 transition-colors"
                    >
                      <Download className="w-4 h-4 text-[var(--link)]" />
                    </a>
                  </div>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </GlassCard>
  );
}
