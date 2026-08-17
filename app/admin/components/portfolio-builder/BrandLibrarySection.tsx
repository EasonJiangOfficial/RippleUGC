"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  GitMerge,

  Plus,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { PfBrand } from "./types";

type Tab = "library" | "review";

/** Brand-logo library + auto-ingest review queue. */
export default function BrandLibrarySection() {
  const [tab, setTab] = useState<Tab>("library");
  const [brands, setBrands] = useState<PfBrand[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  // Create form
  const [name, setName] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [logoPath, setLogoPath] = useState("");
  const [logoPreview, setLogoPreview] = useState("");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Merge selection
  const [mergeTarget, setMergeTarget] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/portfolio-builder/brands");
      if (res.ok) {
        const d = (await res.json()) as { brands: PfBrand[] };
        setBrands(d.brands);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const uploadLogo = async (file: File): Promise<void> => {
    setError(null);
    setUploading(true);
    try {
      const res = await fetch(
        "/api/admin/portfolio-builder/brands/upload-url",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contentType: file.type,
            sizeBytes: file.size,
          }),
        },
      );
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        setError(d.error ?? "Upload failed");
        return;
      }
      const { storagePath, uploadUrl } = (await res.json()) as {
        storagePath: string;
        uploadUrl: string;
      };
      const put = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": file.type },
        body: file,
      });
      if (!put.ok) {
        setError("Could not upload the logo to storage");
        return;
      }
      setLogoPath(storagePath);
      setLogoPreview(URL.createObjectURL(file));
    } finally {
      setUploading(false);
    }
  };

  const create = async (): Promise<void> => {
    setError(null);
    if (!name.trim() || !logoPath) {
      setError("Brand name and an uploaded logo are required.");
      return;
    }
    setBusy("create");
    try {
      const res = await fetch("/api/admin/portfolio-builder/brands", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          logoPath,
          websiteUrl: websiteUrl.trim() || undefined,
        }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        setError(d.error ?? "Could not create brand.");
        return;
      }
      setName("");
      setWebsiteUrl("");
      setLogoPath("");
      setLogoPreview("");
      if (fileRef.current) fileRef.current.value = "";
      await load();
    } finally {
      setBusy(null);
    }
  };

  const patch = async (
    id: string,
    body: Record<string, unknown>,
    key: string,
  ): Promise<void> => {
    setBusy(`${id}:${key}`);
    try {
      await fetch("/api/admin/portfolio-builder/brands", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...body }),
      });
      await load();
    } finally {
      setBusy(null);
    }
  };

  const remove = async (id: string): Promise<void> => {
    if (!confirm("Delete this brand from the library?")) return;
    setBusy(`${id}:delete`);
    try {
      await fetch(
        `/api/admin/portfolio-builder/brands?id=${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
      await load();
    } finally {
      setBusy(null);
    }
  };

  const libraryBrands = brands.filter(
    (b) => b.source === "ADMIN" || b.status === "APPROVED",
  );
  const reviewBrands = brands.filter(
    (b) => b.source === "USER_SUBMITTED" && b.status === "PENDING",
  );
  const approvedTargets = brands.filter((b) => b.status === "APPROVED");

  return (
    <div className="space-y-6">
      {/* Sub-tabs */}
      <div className="flex gap-1 rounded-xl surface-secondary p-1">
        <SubTab
          active={tab === "library"}
          label="Library"
          onClick={() => setTab("library")}
        />
        <SubTab
          active={tab === "review"}
          label={`Review queue${reviewBrands.length ? ` (${reviewBrands.length})` : ""}`}
          onClick={() => setTab("review")}
        />
      </div>

      {tab === "library" && (
        <>
          {/* Add a brand */}
          <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
            <h3 className="text-sm font-medium text-themed">
              Add a brand logo
            </h3>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Brand name"
                className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-10 px-3 text-sm text-themed"
              />
              <input
                value={websiteUrl}
                onChange={(e) => setWebsiteUrl(e.target.value)}
                placeholder="Website URL (optional)"
                className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-10 px-3 text-sm text-themed"
              />
            </div>
            <div className="mt-3 flex items-center gap-3">
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadLogo(f);
                }}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={uploading}
                className="flex items-center gap-1.5 rounded-lg border border-themed px-3 py-2 text-sm text-themed-muted hover:text-themed disabled:opacity-50"
              >
                {uploading ? (
                  <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
                ) : (
                  <Upload className="h-4 w-4" />
                )}
                {logoPath ? "Replace logo" : "Upload logo"}
              </button>
              {logoPreview && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={logoPreview}
                  alt="logo preview"
                  className="h-10 w-10 rounded object-contain"
                />
              )}
            </div>
            {error && (
              <p className="mt-2 text-sm text-[var(--color-danger)]">
                {error}
              </p>
            )}
            <button
              type="button"
              onClick={create}
              disabled={busy === "create"}
              className="mt-3 flex items-center gap-1.5 rounded-lg bg-[var(--accent-fill)] px-4 py-2 text-sm font-semibold text-[var(--accent-fill-label)] hover:bg-[var(--color-primary-hover)] disabled:opacity-60"
            >
              {busy === "create" ? (
                <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
              ) : (
                <Plus className="h-4 w-4" />
              )}
              Add to library
            </button>
          </div>

          {/* Library list */}
          {loading ? (
            <div className="flex justify-center py-16">
              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-themed-muted" />
            </div>
          ) : (
            <div className="space-y-2">
              {libraryBrands.length === 0 && (
                <p className="py-10 text-center text-sm text-themed-muted">
                  The library is empty.
                </p>
              )}
              {libraryBrands.map((b) => (
                <div
                  key={b.id}
                  className="flex items-center justify-between rounded-xl border border-themed bg-[var(--surface)] p-3"
                >
                  <div className="flex items-center gap-3">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={b.logoUrl}
                      alt={b.name}
                      className="h-9 w-9 rounded object-contain"
                    />
                    <div>
                      <p className="text-sm font-medium text-themed">
                        {b.name}
                      </p>
                      <p className="text-xs text-themed-dim">
                        {b.source === "ADMIN" ? "admin" : "user-submitted"}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        patch(b.id, { active: !b.active }, "active")
                      }
                      disabled={busy === `${b.id}:active`}
                      className={`rounded-full px-2.5 py-1 text-xs font-medium ${
                        b.active
                          ? "bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] text-[var(--color-success)]"
                          : "surface-secondary text-themed-muted"
                      }`}
                    >
                      {b.active ? "active" : "hidden"}
                    </button>
                    <button
                      type="button"
                      onClick={() => remove(b.id)}
                      disabled={busy === `${b.id}:delete`}
                      className="rounded-lg p-1.5 text-themed-dim hover:text-[var(--color-danger)]"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {tab === "review" && (
        <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
          <h3 className="text-sm font-medium text-themed">
            User-submitted brands awaiting review
          </h3>
          <p className="mt-1 text-xs text-themed-dim">
            Auto-ingested when a creator uploads a custom logo. Approve to add
            it to the public library, reject to hide it, or merge it into an
            existing brand to dedupe.
          </p>
          {loading ? (
            <div className="flex justify-center py-12">
              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-themed-muted" />
            </div>
          ) : reviewBrands.length === 0 ? (
            <p className="py-10 text-center text-sm text-themed-muted">
              Nothing to review.
            </p>
          ) : (
            <div className="mt-4 space-y-2">
              {reviewBrands.map((b) => (
                <div
                  key={b.id}
                  className="rounded-xl border border-themed bg-[var(--surface)] p-3"
                >
                  <div className="flex items-center gap-3">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={b.logoUrl}
                      alt={b.name}
                      className="h-9 w-9 rounded object-contain"
                    />
                    <div className="flex-1">
                      <p className="text-sm font-medium text-themed">
                        {b.name}
                      </p>
                      <p className="text-xs text-themed-dim">
                        submitted {new Date(b.createdAt).toLocaleDateString()}
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        patch(b.id, { status: "APPROVED" }, "approve")
                      }
                      disabled={busy === `${b.id}:approve`}
                      className="flex items-center gap-1.5 rounded-lg bg-[var(--success-fill)] px-3 py-1.5 text-xs font-medium text-[var(--success-fill-label)] disabled:opacity-50"
                    >
                      <Check className="h-3 w-3" /> Approve
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        patch(b.id, { status: "REJECTED" }, "reject")
                      }
                      disabled={busy === `${b.id}:reject`}
                      className="flex items-center gap-1.5 rounded-lg border border-[var(--color-danger)] px-3 py-1.5 text-xs font-medium text-[var(--color-danger)] disabled:opacity-50"
                    >
                      <X className="h-3 w-3" /> Reject
                    </button>
                    <div className="flex items-center gap-1.5">
                      <Select value={(mergeTarget[b.id]) || "__empty__"} onValueChange={(v) =>
                          setMergeTarget({
                            ...mergeTarget,
                            [b.id]: v,
                          })}>
                        <SelectTrigger className="rounded-lg border border-themed bg-[var(--surface-secondary)] h-8 px-2 text-xs text-themed" id={True}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>

                        <SelectItem value="__empty__">Merge into…</SelectItem>
                        {approvedTargets
                          .filter((t) => t.id !== b.id)
                          .map((t) => (
                            <SelectItem key={t.id} value={t.id}>
                              {t.name}
                            </SelectItem>
                          ))}
                                              </SelectContent>
                      </Select>
                      <button
                        type="button"
                        onClick={() => {
                          const target = mergeTarget[b.id];
                          if (target) {
                            void patch(
                              b.id,
                              { mergeIntoId: target },
                              "merge",
                            );
                          }
                        }}
                        disabled={
                          !mergeTarget[b.id] || busy === `${b.id}:merge`
                        }
                        className="flex items-center gap-1 rounded-lg border border-themed px-2 py-1.5 text-xs text-themed-muted hover:text-themed disabled:opacity-40"
                      >
                        <GitMerge className="h-3 w-3" /> Merge
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function SubTab({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-lg px-4 py-2 text-sm font-medium transition-all ${
        active
          ? "bg-[color-mix(in_srgb,var(--link)_20%,transparent)] text-[var(--link)]"
          : "text-themed-muted hover:text-themed"
      }`}
    >
      {label}
    </button>
  );
}
