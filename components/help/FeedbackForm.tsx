"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useState, useRef } from "react";
import { CheckCircle, ImagePlus, X, FileImage } from "lucide-react";

interface FeedbackFormProps {
  onSwitchToHelp: () => void;
}

type Category = "BUG" | "FEATURE_REQUEST" | "USABILITY" | "OTHER";

const CATEGORIES: { value: Category; label: string }[] = [
  { value: "BUG", label: "Bug" },
  { value: "FEATURE_REQUEST", label: "Feature Request" },
  { value: "USABILITY", label: "Usability" },
  { value: "OTHER", label: "Other" },
];

export function FeedbackForm({ onSwitchToHelp }: FeedbackFormProps) {
  const [category, setCategory] = useState<Category>("BUG");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Validate type and size (5MB max)
    const allowed = ["image/jpeg", "image/png", "image/webp"];
    if (!allowed.includes(file.type)) {
      setError("Only JPEG, PNG, and WebP images are allowed");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError("Image must be under 5MB");
      return;
    }

    setError(null);
    setImageFile(file);
    setImagePreview(URL.createObjectURL(file));
  };

  const removeImage = () => {
    if (imagePreview) URL.revokeObjectURL(imagePreview);
    setImageFile(null);
    setImagePreview(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const uploadScreenshot = async (): Promise<string | undefined> => {
    if (!imageFile) return undefined;

    setUploadingImage(true);
    try {
      // Get presigned URL
      const presignRes = await fetch("/api/help/screenshot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contentType: imageFile.type, sizeBytes: imageFile.size }),
      });

      if (!presignRes.ok) {
        const data = await presignRes.json().catch(() => ({}));
        throw new Error(data.error ?? "Failed to get upload URL");
      }

      const { uploadUrl, path } = await presignRes.json();

      // Upload to S3
      const uploadRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": imageFile.type },
        body: imageFile,
      });

      if (!uploadRes.ok) throw new Error("Failed to upload image");

      return path;
    } finally {
      setUploadingImage(false);
    }
  };

  const handleSubmit = async () => {
    if (message.trim().length < 10 || submitting) return;

    setSubmitting(true);
    setError(null);

    try {
      // Upload screenshot first if attached
      let screenshotPath: string | undefined;
      try {
        screenshotPath = await uploadScreenshot();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to upload image";
        setError(msg);
        setSubmitting(false);
        return;
      }

      const res = await fetch("/api/help/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category,
          message: message.trim(),
          pageUrl: window.location.href,
          userAgent: navigator.userAgent,
          screenshotPath,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Something went wrong" }));
        setError(data.error ?? "Failed to submit feedback");
        return;
      }

      setSubmitted(true);
    } catch {
      setError("Failed to submit feedback. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  if (submitted) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
        <CheckCircle className="h-10 w-10 text-[var(--color-success)]" />
        <div>
          <p className="text-sm font-semibold text-[var(--glass-text)]">
            Thanks for your feedback!
          </p>
          <p className="mt-1 text-xs text-[var(--glass-text-muted)]">
            We&apos;ll review it and get back to you if needed.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => {
              setSubmitted(false);
              setMessage("");
              setCategory("BUG");
              removeImage();
            }}
            className="rounded-xl px-4 py-2 text-sm font-medium text-[var(--glass-text-muted)] hover:bg-[var(--surface-hover)] transition-colors"
          >
            Submit another
          </button>
          <button
            type="button"
            onClick={onSwitchToHelp}
            className="rounded-xl bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-[var(--color-primary-foreground)]"
          >
            Ask a question
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col p-4">
      <p className="mb-4 text-xs text-[var(--glass-text-muted)]">
        Report bugs, request features, or share any feedback.
      </p>

      {/* Category pills */}
      <div className="mb-4 flex flex-wrap gap-2">
        {CATEGORIES.map((cat) => (
          <button
            key={cat.value}
            type="button"
            onClick={() => setCategory(cat.value)}
            className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
              category === cat.value
                ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                : "bg-[var(--surface-secondary)] text-[var(--glass-text-muted)] hover:text-[var(--glass-text)]"
            }`}
          >
            {cat.label}
          </button>
        ))}
      </div>

      {/* Message */}
      <textarea
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        placeholder={
          category === "BUG"
            ? "Describe the bug: what happened and what you expected..."
            : category === "FEATURE_REQUEST"
              ? "What feature would you like to see?"
              : category === "USABILITY"
                ? "What's hard to use or confusing?"
                : "Share your feedback..."
        }
        rows={5}
        className="mb-3 flex-1 resize-none rounded-xl border border-[var(--glass-border)] bg-[var(--surface-secondary)] px-3 py-2 text-sm text-[var(--glass-text)] placeholder:text-[var(--glass-text-dim)] focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]"
      />

      {/* Image upload */}
      <div className="mb-3">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={handleImageSelect}
          className="hidden"
        />

        {imageFile ? (
          <div className="flex items-center gap-2.5 rounded-lg border border-[var(--glass-border)] bg-[var(--surface-secondary)] px-3 py-2">
            <FileImage className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium text-[var(--glass-text)]">
                {imageFile.name}
              </p>
              <p className="text-[10px] text-[var(--glass-text-dim)]">
                {(imageFile.size / 1024).toFixed(0)} KB
              </p>
            </div>
            <button
              type="button"
              onClick={removeImage}
              className="shrink-0 rounded-md p-1 text-[var(--glass-text-dim)] hover:bg-[var(--surface-hover)] hover:text-[var(--color-danger)] transition-colors"
              aria-label="Remove image"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-[var(--glass-text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--glass-text)] transition-colors"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            Attach screenshot (max 5MB)
          </button>
        )}
      </div>

      {error && (
        <p className="mb-2 text-xs text-[var(--color-danger)]">{error}</p>
      )}

      {/* Submit */}
      <button
        type="button"
        onClick={handleSubmit}
        disabled={message.trim().length < 10 || submitting}
        className="flex h-10 items-center justify-center rounded-control bg-[var(--color-primary)] text-sm font-medium text-[var(--color-primary-foreground)] transition-opacity disabled:opacity-40"
      >
        {submitting ? (
          <span className="flex items-center gap-2">
            <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
            {uploadingImage ? "Uploading image..." : "Submitting..."}
          </span>
        ) : (
          "Submit Feedback"
        )}
      </button>

      <p className="mt-2 text-center text-[10px] text-[var(--glass-text-dim)]">
        {message.trim().length < 10 && message.trim().length > 0
          ? `${10 - message.trim().length} more characters needed`
          : ""}
      </p>
    </div>
  );
}
