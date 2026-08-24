"use client";

/**
 * Callers: app/dashboard/portfolio/page.tsx, ProfileEditor.test.tsx,
 * CreatorPortfolioEditorHarness. API: GET/PUT /api/portfolio/profile.
 * Owner: View Portfolio top-right, full share URL, niches, brand selectors,
 * public contact email. Keep all prior asks.
 */
import { useEffect, useState, type ReactNode } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Input } from "@/components/ui/Input";
import { Toggle } from "@/components/ui/Toggle";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { fmtCompact } from "@/components/leaderboard/shared";
import type { CreatorProfileEditorData } from "@/lib/marketplace/types";

type Status = "loading" | "ready" | "error";
type SaveMsg =
  | { type: "success"; text: string }
  | { type: "error"; text: string; reasons?: string[] }
  | null;

function splitList(s: string): string[] {
  return s
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

function sharePath(slug: string): string {
  return `/portfolio/${slug}`;
}

export function ProfileEditor() {
  const [status, setStatus] = useState<Status>("loading");
  const [data, setData] = useState<CreatorProfileEditorData | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<SaveMsg>(null);
  const [copied, setCopied] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);

  const [displayName, setDisplayName] = useState("");
  const [headline, setHeadline] = useState("");
  const [bio, setBio] = useState("");
  const [tagline, setTagline] = useState("");
  const [niches, setNiches] = useState<string[]>([]);
  const [nicheDraft, setNicheDraft] = useState("");
  const [tags, setTags] = useState("");
  const [hidden, setHidden] = useState(false);
  const [publicEmail, setPublicEmail] = useState("");
  const [selectedBrandKeys, setSelectedBrandKeys] = useState<string[]>([]);

  function hydrate(d: CreatorProfileEditorData) {
    setData(d);
    setDisplayName(d.settings.displayName);
    setHeadline(d.settings.headline ?? "");
    setBio(d.settings.bio ?? "");
    setTagline(d.settings.tagline ?? "");
    setNiches(d.settings.niches);
    setTags(d.settings.tags.join(", "));
    setHidden(d.settings.hidden);
    setPublicEmail(d.settings.publicEmail ?? "");
    const poolKeys = d.pool.brands.map((b) => b.key);
    const saved = d.settings.curation.featuredBrandIds;
    setSelectedBrandKeys(saved.length > 0 ? saved : poolKeys);
  }

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/portfolio/profile");
        if (!res.ok) throw new Error(String(res.status));
        const d = (await res.json()) as CreatorProfileEditorData;
        if (active) {
          hydrate(d);
          setStatus("ready");
        }
      } catch {
        if (active) setStatus("error");
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!data?.slug) {
      setShareUrl(null);
      return;
    }
    setShareUrl(`${window.location.origin}${sharePath(data.slug)}`);
  }, [data?.slug]);

  async function copyShareLink() {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  function addNiche(raw: string) {
    const name = raw.trim();
    if (!name) return;
    setNiches((prev) => (prev.includes(name) || prev.length >= 8 ? prev : [...prev, name]));
    setNicheDraft("");
  }

  async function save() {
    if (!data) return;
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch("/api/portfolio/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          hidden,
          listed: data.settings.listed,
          tags: splitList(tags),
          headline: headline.trim() || null,
          displayName: displayName.trim() || data.settings.displayName || "Creator",
          bio: bio.trim() || null,
          tagline: tagline.trim() || null,
          niches,
          publicEmail: publicEmail.trim() || null,
          curation: {
            ...data.settings.curation,
            featuredBrandIds: selectedBrandKeys,
          },
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setMsg({
          type: "error",
          text: json?.error ?? "Could not save.",
          reasons: json?.reasons,
        });
        return;
      }
      hydrate(json as CreatorProfileEditorData);
      setMsg({ type: "success", text: "Portfolio saved." });
    } catch {
      setMsg({ type: "error", text: "Network error. Please try again." });
    } finally {
      setSaving(false);
    }
  }

  if (status === "loading") {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner />
      </div>
    );
  }
  if (status === "error" || !data) {
    return (
      <GlassCard className="p-6">
        <p className="text-themed">Couldn&apos;t load your portfolio. Please refresh.</p>
      </GlassCard>
    );
  }
  const preview = data.preview;
  const suggestions = (data.suggestedNiches ?? []).filter((n) => !niches.includes(n));

  return (
    <div className="space-y-6">
      <header className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-heading-3 text-themed">Portfolio</h1>
          <p className="mt-1.5 text-body-sm text-themed-muted">
            Edit how brands see you.
          </p>
        </div>
        {shareUrl && (
          <a
            href={shareUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="glass-button-primary inline-flex h-11 shrink-0 items-center justify-center px-5 text-sm font-semibold"
          >
            View Portfolio
          </a>
        )}
      </header>

      <GlassCard className="space-y-4 p-6">
        <h2 className="text-lg font-semibold text-themed">Basics</h2>
        <Field label="Display name">
          <Input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            maxLength={80}
            placeholder="Your name"
          />
        </Field>
        <Field label="Headline" hint="One line shown on your card and portfolio hero.">
          <Input
            value={headline}
            onChange={(e) => setHeadline(e.target.value)}
            maxLength={160}
            placeholder="e.g. Beauty and lifestyle UGC that converts"
          />
        </Field>
        <Field label="Bio">
          <textarea
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            maxLength={1200}
            rows={4}
            placeholder="Tell brands what you make and who you make it for."
            className="w-full rounded-xl border border-themed bg-[var(--surface-secondary)] px-4 py-3 text-sm text-themed placeholder:text-themed-dim focus:border-[var(--color-primary)] focus:outline-none"
          />
        </Field>
        <Field
          label="Public contact email"
          hint="Shown on your public portfolio as a mailto link. Not your login email."
        >
          <Input
            type="email"
            value={publicEmail}
            onChange={(e) => setPublicEmail(e.target.value)}
            maxLength={254}
            placeholder="you@brandmail.com"
          />
        </Field>
        {data.hasPortfolio && (
          <Field label="Search tags" hint="Comma-separated. Helps brands find you.">
            <Input
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="ugc, grwm, founder-led"
            />
          </Field>
        )}
      </GlassCard>

      <GlassCard className="space-y-4 p-6">
        <h2 className="text-lg font-semibold text-themed">Niches</h2>
        <p className="text-sm text-themed-muted">
          Add the niches you work in. These show on your public portfolio.
        </p>
        {niches.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {niches.map((n) => (
              <li
                key={n}
                className="inline-flex items-center gap-2 rounded-full border border-themed bg-[var(--surface-secondary)] px-3 py-1 text-sm text-themed"
              >
                {n}
                <button
                  type="button"
                  onClick={() => setNiches((prev) => prev.filter((x) => x !== n))}
                  className="text-themed-muted hover:text-themed"
                  aria-label={`Remove ${n}`}
                >
                  x
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={nicheDraft}
            onChange={(e) => setNicheDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addNiche(nicheDraft);
              }
            }}
            placeholder="Type a niche and press Enter"
            maxLength={48}
          />
          <Button type="button" variant="secondary" onClick={() => addNiche(nicheDraft)}>
            Add
          </Button>
        </div>
        {suggestions.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {suggestions.slice(0, 12).map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => addNiche(n)}
                className="rounded-full border border-themed px-3 py-1 text-xs text-themed-muted transition hover:border-[var(--color-primary)] hover:text-themed"
              >
                {n}
              </button>
            ))}
          </div>
        )}
      </GlassCard>

      {data.slug && shareUrl && (
        <GlassCard className="space-y-3 p-6">
          <h2 className="text-lg font-semibold text-themed">Share link</h2>
          <p className="text-sm text-themed-muted">
            Copy this link to share your portfolio with brands.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <a
              href={shareUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-w-0 break-all rounded-xl bg-[var(--surface-secondary)] px-3 py-2 text-sm text-[var(--color-primary)] underline underline-offset-4"
            >
              {shareUrl}
            </a>
            <Button type="button" variant="secondary" onClick={copyShareLink}>
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        </GlassCard>
      )}

      {data.pool.brands.length > 0 && (
        <GlassCard className="space-y-4 p-6">
          <h2 className="text-lg font-semibold text-themed">Brands to show</h2>
          <p className="text-sm text-themed-muted">
            These come from open UGC Deals you are on. Pick which brands appear
            on your public portfolio.
          </p>
          <ul className="space-y-2">
            {data.pool.brands.map((b) => {
              const checked = selectedBrandKeys.includes(b.key);
              return (
                <li key={b.key}>
                  <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-themed bg-[var(--surface-secondary)] px-3 py-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedBrandKeys((prev) =>
                          checked ? prev.filter((k) => k !== b.key) : [...prev, b.key],
                        )
                      }
                    />
                    {b.logoUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={b.logoUrl} alt="" className="h-6 w-6 rounded object-cover" />
                    )}
                    <span className="text-sm font-medium text-themed">{b.name}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </GlassCard>
      )}

      <GlassCard className="space-y-4 p-6">
        <h2 className="text-lg font-semibold text-themed">Visibility</h2>
        <p className="text-sm text-themed-muted">
          Your portfolio is shown in the public creator marketplace by default, so
          brands can discover you. Turn this on to hide yourself.
        </p>
        <Toggle
          checked={hidden}
          onChange={setHidden}
          label="Hide me from the marketplace"
          description="When on, you won't appear in the directory and your public portfolio page won't be visible."
        />
        {hidden && (
          <div className="rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] p-4">
            <p className="text-sm text-themed">
              You&apos;re hidden. Your public portfolio
              {data.slug ? ` (${sharePath(data.slug)})` : ""} isn&apos;t visible
              and you won&apos;t show up in the directory.
            </p>
          </div>
        )}
      </GlassCard>

      {preview && (
        <GlassCard className="space-y-3 p-6">
          <h2 className="text-lg font-semibold text-themed">Live preview</h2>
          <p className="text-sm text-themed-muted">
            Your stats and work are pulled live from your connected accounts.
            This is what brands see.
          </p>
          <div className="flex flex-wrap gap-6 pt-1">
            <PreviewStat label="Total views" value={fmtCompact(preview.totalViews)} />
            <PreviewStat
              label="UGC Deal views"
              value={fmtCompact(preview.campaignViews)}
            />
            <PreviewStat label="Videos" value={fmtCompact(preview.videoCount)} />
            <PreviewStat label="Followers" value={fmtCompact(preview.followers)} />
            <PreviewStat
              label="Engagement"
              value={formatEngagementRate(preview.engagementRate)}
            />
          </div>
        </GlassCard>
      )}

      <div className="flex items-center gap-4">
        <Button onClick={save} isLoading={saving} disabled={saving}>
          Save portfolio
        </Button>
        {msg?.type === "success" && (
          <span className="text-sm text-[var(--color-success)]">{msg.text}</span>
        )}
        {msg?.type === "error" && (
          <span className="text-sm text-[var(--color-danger)]">{msg.text}</span>
        )}
      </div>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-themed">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-themed-dim">{hint}</span>}
    </label>
  );
}

function formatEngagementRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "0%";
  return `${(rate * 100).toFixed(1)}%`;
}

function PreviewStat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="font-mono text-2xl tabular-nums text-themed">{value}</div>
      <div className="text-xs uppercase tracking-wide text-themed-dim">{label}</div>
    </div>
  );
}
