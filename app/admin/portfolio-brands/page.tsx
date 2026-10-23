"use client";
/**
 * ⛔ RETIRED — OLD PORTFOLIO BUILDER (owner, 2026-08-27:
 * "comment out the whole portoflio builder code now theres a differnet ripple
 * portofolio feaure" / "commeted out for old portfolio maker").
 *
 * This file is kept, not deleted. The middleware 404s every route below while
 * PORTFOLIO_BUILDER_ENABLED is false. THE SWITCH LIVES IN
 * lib/portfolio/builder-enabled.ts — flip it to bring this back.
 */
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";

/** Admin — manage the portfolio brand-logo library. */

interface AdminBrand {
  id: string;
  name: string;
  slug: string;
  logoPath: string;
  logoUrl: string;
  websiteUrl: string | null;
  active: boolean;
  sortOrder: number;
}

export default function AdminPortfolioBrandsPage() {
  const [brands, setBrands] = useState<AdminBrand[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [logoPath, setLogoPath] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/portfolio-brands");
      if (res.ok) {
        const d = (await res.json()) as { brands: AdminBrand[] };
        setBrands(d.brands);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async (): Promise<void> => {
    setError(null);
    if (!name.trim() || !logoPath.trim()) {
      setError("Name and logo storage path are required.");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/admin/portfolio-brands", {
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
      setLogoPath("");
      setWebsiteUrl("");
      await load();
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string): Promise<void> => {
    await fetch(`/api/admin/portfolio-brands?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    await load();
  };

  const toggleActive = async (b: AdminBrand): Promise<void> => {
    await fetch("/api/admin/portfolio-brands", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: b.id, active: !b.active }),
    });
    await load();
  };

  return (
    <main className="mx-auto max-w-3xl px-6 py-10">
      <h1 className="text-heading-3">Portfolio brand library</h1>
      <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
        Logos creators can pick from in the portfolio form. Upload the logo to
        S3 first, then paste its storage key here.
      </p>

      <div className="mt-6 rounded-xl border border-[var(--input-border)] bg-[var(--surface)] p-4">
        <p className="text-sm font-medium">Add a brand</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Brand name"
            className="rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
          />
          <input
            value={logoPath}
            onChange={(e) => setLogoPath(e.target.value)}
            placeholder="S3 key (portfolio-assets/…)"
            className="rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
          />
          <input
            value={websiteUrl}
            onChange={(e) => setWebsiteUrl(e.target.value)}
            placeholder="Website URL (optional)"
            className="rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
          />
        </div>
        {error && (
          <p className="mt-2 text-sm text-[var(--color-danger)]">{error}</p>
        )}
        <button
          type="button"
          onClick={create}
          disabled={saving}
          className="mt-3 flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-semibold text-[var(--color-primary-foreground)] disabled:opacity-60"
        >
          {saving ? (
            <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
          ) : (
            <Plus className="h-4 w-4" />
          )}
          Add brand
        </button>
      </div>

      {loading ? (
        <div className="flex justify-center py-16">
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} />
        </div>
      ) : (
        <div className="mt-6 space-y-2">
          {brands.length === 0 && (
            <p className="py-10 text-center text-sm text-[var(--glass-text-muted)]">
              The library is empty.
            </p>
          )}
          {brands.map((b) => (
            <div
              key={b.id}
              className="flex items-center justify-between rounded-xl border border-[var(--input-border)] bg-[var(--surface)] p-3"
            >
              <div className="flex items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={b.logoUrl}
                  alt={b.name}
                  className="h-9 w-9 rounded object-contain"
                />
                <div>
                  <p className="text-sm font-medium">{b.name}</p>
                  <p className="text-xs text-[var(--glass-text-dim)]">
                    {b.slug}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => toggleActive(b)}
                  className={`rounded-full px-2.5 py-1 text-xs font-medium ${
                    b.active
                      ? "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]"
                      : "bg-[var(--surface-secondary)] text-[var(--glass-text-muted)]"
                  }`}
                >
                  {b.active ? "active" : "hidden"}
                </button>
                <button
                  type="button"
                  onClick={() => remove(b.id)}
                  className="rounded-lg p-1.5 text-[var(--glass-text-dim)] hover:text-[var(--color-danger)]"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
