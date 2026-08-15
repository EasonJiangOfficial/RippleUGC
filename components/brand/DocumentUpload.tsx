"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { motion, AnimatePresence } from "framer-motion";
import {
  Upload,
  File as FileIcon,
  Image,
  Video,
  FileText,
  Trash2,
  Download,
} from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

interface DocumentItem {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  category: string;
  createdAt: string;
  downloadUrl: string;
}

const CATEGORIES = [
  { value: "GENERAL", label: "General" },
  { value: "BRAND_GUIDELINES", label: "Brand Guidelines" },
  { value: "VIDEO_GUIDELINES", label: "Video Guidelines" },
  { value: "WARMUP", label: "Warmup Process" },
  { value: "CONTACT", label: "Contact Info" },
];

const ACCEPT = ".pdf,.jpg,.jpeg,.png,.gif,.webp,.mp4,.mov,.webm,.doc,.docx,.pptx";

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(1)} KB`;
  return `${bytes} B`;
}

function getCategoryColor(cat: string): string {
  switch (cat) {
    // `text-purple-300` and `text-gray-300` measured 1.25:1 and 1.04:1 on the
    // white card in Day — both badges rendered blank. `components/brand/
    // DocumentList.tsx:37,41` is the byte-identical twin that HAD been
    // migrated; this file is the copy that was missed.
    //
    // One deliberate difference from that twin: it uses `text-purple-600`,
    // which measures 3.81:1 on its own 20% plate — still under the 4.5:1 floor
    // this 12px badge needs. purple-700 clears it at 5.00:1. ⚠️ DocumentList
    // still carries the 600 and needs the same one-step change.
    // (Purple has no token: the V2.1 palette is one pigment plus ok/warn/danger,
    // so the hue itself is a separate design call — see this file's entry on
    // the no-hardcoded-palette allowlist.)
    case "BRAND_GUIDELINES": return "bg-purple-500/20 text-purple-700 dark:text-purple-300";
    case "VIDEO_GUIDELINES": return "bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] text-[var(--color-primary)]";
    case "WARMUP": return "bg-[color-mix(in_srgb,var(--color-warning)_20%,transparent)] text-[var(--color-warning)]";
    case "CONTACT": return "bg-[color-mix(in_srgb,var(--color-success)_20%,transparent)] text-[var(--color-success)]";
    default: return "surface-secondary text-themed-muted";
  }
}

function getFileIcon(mimeType: string) {
  if (mimeType.startsWith("image/")) return Image;
  if (mimeType.startsWith("video/")) return Video;
  if (mimeType.includes("pdf") || mimeType.includes("word") || mimeType.includes("presentation"))
    return FileText;
  return FileIcon;
}

interface DocumentUploadProps {
  campaignId: string;
}

export function DocumentUpload({ campaignId }: DocumentUploadProps) {
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [category, setCategory] = useState("GENERAL");
  const [dragOver, setDragOver] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const toast = useToast();

  const fetchDocuments = useCallback(async () => {
    const res = await fetch(`/api/brand/campaigns/${campaignId}/documents`);
    if (res.ok) {
      const data = await res.json();
      setDocuments(data);
    }
    setLoading(false);
  }, [campaignId]);

  useEffect(() => {
    fetchDocuments();
  }, [fetchDocuments]);

  const handleUpload = async (file: File) => {
    if (file.size > 524288000) {
      toast.error("File is too large (max 500MB)");
      return;
    }

    setUploading(true);
    setUploadProgress(0);

    const formData = new FormData();
    formData.append("file", file);
    formData.append("category", category);

    // Simulate progress since fetch doesn't support progress natively
    const progressInterval = setInterval(() => {
      setUploadProgress((prev) => Math.min(prev + 10, 90));
    }, 200);

    try {
      const res = await fetch(`/api/brand/campaigns/${campaignId}/documents`, {
        method: "POST",
        body: formData,
      });

      setUploadProgress(100);

      if (res.ok) {
        const newDoc = await res.json();
        setDocuments((prev) => [newDoc, ...prev]);
      } else {
        toast.error("Failed to upload document");
      }
    } catch {
      toast.error("Failed to upload document");
    } finally {
      clearInterval(progressInterval);
      setTimeout(() => {
        setUploading(false);
        setUploadProgress(0);
      }, 500);
    }
  };

  const handleDelete = async (docId: string) => {
    setDeletingId(docId);
    try {
      const res = await fetch(
        `/api/brand/campaigns/${campaignId}/documents/${docId}`,
        { method: "DELETE" }
      );
      if (res.ok) {
        setDocuments((prev) => prev.filter((d) => d.id !== docId));
      } else {
        toast.error("Failed to delete document");
      }
    } catch {
      toast.error("Failed to delete document");
    } finally {
      setDeletingId(null);
    }
  };

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      const file = e.dataTransfer.files[0];
      if (file) handleUpload(file);
    },
    [category, campaignId]
  );

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleUpload(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  return (
    <GlassCard className="p-6 space-y-5">
      <h3 className="text-lg font-semibold text-themed">Onboarding Documents</h3>

      <div className="flex items-center gap-3">
        <label className="text-sm text-themed-dim">Category:</label>
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="bg-black/10 dark:bg-white/5 border border-themed rounded-lg px-3 py-1.5 text-sm text-themed focus:outline-none focus:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)]"
        >
          {CATEGORIES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </div>

      {/* Drop zone */}
      <div
        role="button"
        tabIndex={0}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        onClick={() => fileInputRef.current?.click()}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") fileInputRef.current?.click(); }}
        className={`border-2 border-dashed rounded-xl p-8 text-center transition-colors cursor-pointer ${
          dragOver
            ? "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]"
            : "border-themed hover:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)]"
        }`}
      >
        <Upload className="w-8 h-8 mx-auto mb-3 text-themed-dim" />
        <p className="text-sm text-themed-muted">
          Drag & drop a file here, or click to browse
        </p>
        <p className="text-xs text-themed-dim mt-1">
          PDF, images, videos, docs (max 500MB)
        </p>
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPT}
          onChange={handleFileChange}
          className="hidden"
        />
      </div>

      {/* Upload progress */}
      {uploading && (
        <div className="space-y-1">
          <div className="h-2 bg-black/10 dark:bg-white/10 rounded-full overflow-hidden">
            <motion.div
              className="h-full bg-blue-500 rounded-full"
              initial={{ width: 0 }}
              animate={{ width: `${uploadProgress}%` }}
              transition={{ duration: 0.3 }}
            />
          </div>
          <p className="text-xs text-themed-dim text-right">{uploadProgress}%</p>
        </div>
      )}

      {/* Document list */}
      {loading ? (
        <p className="text-sm text-themed-dim">Loading documents...</p>
      ) : documents.length === 0 ? (
        <p className="text-sm text-themed-dim">No documents uploaded yet.</p>
      ) : (
        <div className="space-y-2">
          <AnimatePresence mode="popLayout">
            {documents.map((doc) => {
              const Icon = getFileIcon(doc.mimeType);
              return (
                <motion.div
                  key={doc.id}
                  layout
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  className="flex items-center gap-3 p-3 rounded-lg bg-black/5 dark:bg-white/5"
                >
                  <Icon className="w-5 h-5 text-themed-dim shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-themed truncate">{doc.filename}</p>
                    <p className="text-xs text-themed-dim">{formatBytes(doc.sizeBytes)}</p>
                  </div>
                  <span
                    className={`text-xs px-2 py-0.5 rounded-full shrink-0 ${getCategoryColor(
                      doc.category
                    )}`}
                  >
                    {CATEGORIES.find((c) => c.value === doc.category)?.label ?? doc.category}
                  </span>
                  <a
                    href={doc.downloadUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-1.5 rounded-lg hover:bg-white/10 transition-colors"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Download className="w-4 h-4 text-themed-dim" />
                  </a>
                  <button
                    onClick={() => handleDelete(doc.id)}
                    disabled={deletingId === doc.id}
                    className="p-1.5 rounded-lg hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] transition-colors disabled:opacity-50"
                  >
                    {deletingId === doc.id ? (
                      <RippleLoader variant="inline" hideLabel label="Deleting" size={16} />
                    ) : (
                      <Trash2 className="w-4 h-4 text-[var(--color-danger)]" />
                    )}
                  </button>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      )}
    </GlassCard>
  );
}
