"use client";

/**
 * Callers: app/dashboard/portfolio/page.tsx, ProfileEditor.test.tsx,
 * CreatorPortfolioEditorHarness. API: GET/PUT /api/portfolio/profile.
 * Owner: two-column card grid matching /settings (SettingsColumns + Card p-4).
 * Keep every field already shipped: display name, headline, bio, public
 * contact email, niches chips, brand pickers from open UGC Deals,
 * View Portfolio top-right, full share URL + copy.
 */
import { useEffect, useState, type ReactNode } from "react";
import {
  BarChart3,
  Building2,
  EyeOff,
  Link2,
  Plus,
  SlidersHorizontal,
  Tag,
  User,
} from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { Input } from "@/components/ui/Input";
import { Toggle } from "@/components/ui/Toggle";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { SettingsCardHeader } from "@/components/settings/SettingsCardHeader";
import {
  SettingsColumns,
  SettingsStack,
} from "@/components/settings/SettingsLayout";
import { fmtCompact } from "@/components/leaderboard/shared";
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import type { CreatorProfileEditorData, MarketplaceBrand } from "@/lib/marketplace/types";
import {
  DEFAULT_PORTFOLIO_DISPLAY,
  filterOpenUgcDeals,
  openDealToBrand,
  parseOpenUgcDealList,
  PORTFOLIO_CHART_KEYS,
  PORTFOLIO_CHART_LABELS,
  PORTFOLIO_STAT_KEYS,
  PORTFOLIO_STAT_LABELS,
  normalizePortfolioDisplay,
  type OpenUgcDeal,
  type PortfolioDisplay,
} from "@/lib/marketplace/profile-display";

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

function isEditorSavePayload(json: unknown): json is CreatorProfileEditorData {
  if (!json || typeof json !== "object") return false;
  const settings = (json as { settings?: unknown }).settings;
  return !!settings && typeof settings === "object";
}

function saveKeptSubmittedFields(
  submitted: {
    email: string;
    niches: string[];
    hiddenBrandIds: string[];
    extraKeys: string[];
  },
  settings: CreatorProfileEditorData["settings"],
): boolean {
  const returnedEmail = (settings.publicEmail ?? "").trim();
  if (submitted.email && returnedEmail !== submitted.email) return false;
  const returned = new Set(settings.niches ?? []);
  if (!submitted.niches.every((n) => returned.has(n))) return false;
  const returnedHidden = new Set(settings.curation.hiddenBrandIds ?? []);
  if (!submitted.hiddenBrandIds.every((id) => returnedHidden.has(id))) return false;
  const returnedExtras = new Set(
    (settings.curation.showcaseBrands ?? []).map((b) => b.key),
  );
  return submitted.extraKeys.every((id) => returnedExtras.has(id));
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
  const [selectedDeals, setSelectedDeals] = useState<MarketplaceBrand[]>([]);
  const [openCatalog, setOpenCatalog] = useState<OpenUgcDeal[] | null>(null);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [display, setDisplay] = useState<PortfolioDisplay>(DEFAULT_PORTFOLIO_DISPLAY);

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
    setDisplay(normalizePortfolioDisplay(d.settings.display));
    const extras = d.settings.curation.showcaseBrands ?? [];
    const hiddenIds = new Set(d.settings.curation.hiddenBrandIds ?? []);
    const byKey = new Map<string, MarketplaceBrand>();
    for (const b of d.pool.brands) {
      if (!hiddenIds.has(b.key)) byKey.set(b.key, b);
    }
    for (const b of extras) {
      if (!byKey.has(b.key)) byKey.set(b.key, b);
    }
    setSelectedDeals([...byKey.values()]);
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
    if (status !== "ready") return;
    let active = true;
    fetch("/api/campaigns/joinable")
      .then((r) => (r.ok ? r.json() : { campaigns: [] }))
      .then((json: unknown) => {
        if (active) setOpenCatalog(parseOpenUgcDealList(json));
      })
      .catch(() => {
        if (active) setOpenCatalog([]);
      });
    return () => {
      active = false;
    };
  }, [status]);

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
          display,
          curation: {
            ...data.settings.curation,
            featuredBrandIds: data.settings.curation.featuredBrandIds,
            hiddenBrandIds: data.pool.brands
              .filter((b) => !selectedDeals.some((s) => s.key === b.key))
              .map((b) => b.key),
            showcaseBrands: selectedDeals.filter(
              (b) => !data.pool.brands.some((m) => m.key === b.key),
            ),
          },
        }),
      });
      const json: unknown = await res.json();
      if (!res.ok) {
        const err = json as {
          error?: string;
          reasons?: string[];
          issues?: { formErrors?: string[]; fieldErrors?: Record<string, string[]> };
        };
        const issueReasons =
          err.issues?.formErrors ??
          (err.issues?.fieldErrors
            ? Object.values(err.issues.fieldErrors).flat()
            : undefined);
        setMsg({
          type: "error",
          text: err.error ?? "Could not save.",
          reasons: err.reasons ?? issueReasons,
        });
        return;
      }
      const poolKeys = new Set(data.pool.brands.map((b) => b.key));
      const submitted = {
        email: publicEmail.trim(),
        niches,
        hiddenBrandIds: data.pool.brands
          .filter((b) => !selectedDeals.some((s) => s.key === b.key))
          .map((b) => b.key),
        extraKeys: selectedDeals.filter((b) => !poolKeys.has(b.key)).map((b) => b.key),
      };
      if (!isEditorSavePayload(json) || !saveKeptSubmittedFields(submitted, json.settings)) {
        setMsg({ type: "error", text: "Could not save." });
        return;
      }
      hydrate(json);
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
      <Card className="p-4">
        <p className="text-themed">Couldn&apos;t load your portfolio. Please refresh.</p>
      </Card>
    );
  }
  const preview = data.preview;
  const suggestions = (data.suggestedNiches ?? []).filter((n) => !niches.includes(n));

  return (
    <SettingsStack data-testid="portfolio-settings">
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
            className="glass-button-primary inline-flex h-9 shrink-0 items-center justify-center px-4 text-sm font-semibold"
          >
            View Portfolio
          </a>
        )}
      </header>

      <SettingsColumns data-testid="portfolio-settings-columns">
        <Card className="p-4">
          <SettingsCardHeader
            icon={User}
            title="Basics"
            description="Name, headline, bio, and public contact."
          />
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Display name">
                <Input
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  maxLength={80}
                  placeholder="Your name"
                />
              </Field>
              <Field
                label="Headline"
                hint="One line shown on your card and portfolio hero."
              >
                <Input
                  value={headline}
                  onChange={(e) => setHeadline(e.target.value)}
                  maxLength={160}
                  placeholder="e.g. Beauty and lifestyle UGC that converts"
                />
              </Field>
            </div>
            <Field label="Bio">
              <textarea
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                maxLength={1200}
                rows={4}
                placeholder="Tell brands what you make and who you make it for."
                className="glass-input w-full resize-y rounded-xl px-4 py-3 text-sm text-themed placeholder:text-themed-dim"
              />
            </Field>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field
                label="Public contact email"
                hint="Add a public contact email to show Connect with me. Not your login email."
              >
                <Input
                  type="email"
                  value={publicEmail}
                  onChange={(e) => setPublicEmail(e.target.value)}
                  maxLength={254}
                  placeholder="you@brandmail.com"
                />
              </Field>
              {data.hasPortfolio ? (
                <Field label="Search tags" hint="Comma-separated. Helps brands find you.">
                  <Input
                    value={tags}
                    onChange={(e) => setTags(e.target.value)}
                    placeholder="ugc, grwm, founder-led"
                  />
                </Field>
              ) : (
                <div />
              )}
            </div>
          </div>
        </Card>

        <Card className="p-4">
          <SettingsCardHeader
            icon={Tag}
            title="Niches"
            description="Add the niches you work in. These show on your public portfolio."
          />
          {niches.length > 0 && (
            <ul className="mb-4 flex flex-wrap gap-2">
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
            <div className="min-w-0 flex-1">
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
            </div>
            <Button type="button" size="sm" variant="secondary" onClick={() => addNiche(nicheDraft)}>
              Add
            </Button>
          </div>
          {suggestions.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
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
        </Card>

        {data.slug && shareUrl && (
          <Card className="p-4">
            <SettingsCardHeader
              icon={Link2}
              title="Share link"
              description="Copy this link to share your portfolio with brands."
            />
            <div className="flex items-center gap-3">
              <a
                href={shareUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="min-w-0 flex-1 break-all rounded-xl bg-[var(--surface-secondary)] px-3 py-2 text-sm text-[var(--color-primary)] underline underline-offset-4"
              >
                {shareUrl}
              </a>
              <Button type="button" size="sm" variant="secondary" onClick={copyShareLink}>
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
          </Card>
        )}

        <Card className="p-4" data-testid="portfolio-ugc-deals">
          <SettingsCardHeader
            icon={Building2}
            meaning="brand"
            title="UGC deals"
            description="Deals you join or create show here automatically. Uncheck to hide one from your public portfolio. Add more from open UGC deals without joining."
          />
          {data.pool.brands.length === 0 && selectedDeals.length === 0 ? (
            <p className="mb-4 text-sm text-themed-muted">
              No UGC deals on your account yet. Join or create one and it will show
              here. You can also add open UGC deals below.
            </p>
          ) : (
            <ul className="mb-4 space-y-2">
              {data.pool.brands.map((b) => {
                const checked = selectedDeals.some((s) => s.key === b.key);
                return (
                  <li key={b.key}>
                    <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-themed bg-[var(--surface-secondary)] px-3 py-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelectedDeals((prev) =>
                            checked
                              ? prev.filter((s) => s.key !== b.key)
                              : [...prev, b],
                          )
                        }
                      />
                      {b.logoUrl ? (
                        <ImageWithFallback
                          src={b.logoUrl}
                          alt=""
                          className="h-6 w-6 rounded object-cover"
                          fallback={
                            <span className="flex h-6 w-6 items-center justify-center rounded bg-[var(--surface)] text-xs text-themed-muted">
                              {b.name.charAt(0)}
                            </span>
                          }
                        />
                      ) : (
                        <span className="flex h-6 w-6 items-center justify-center rounded bg-[var(--surface)] text-xs text-themed-muted">
                          {b.name.charAt(0)}
                        </span>
                      )}
                      <span className="text-sm font-medium text-themed">{b.name}</span>
                    </label>
                  </li>
                );
              })}
              {selectedDeals
                .filter((s) => !data.pool.brands.some((m) => m.key === s.key))
                .map((b) => (
                  <li key={b.key}>
                    <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-themed bg-[var(--surface-secondary)] px-3 py-2">
                      <input
                        type="checkbox"
                        checked
                        onChange={() =>
                          setSelectedDeals((prev) => prev.filter((s) => s.key !== b.key))
                        }
                      />
                      {b.logoUrl ? (
                        <ImageWithFallback
                          src={b.logoUrl}
                          alt=""
                          className="h-6 w-6 rounded object-cover"
                          fallback={
                            <span className="flex h-6 w-6 items-center justify-center rounded bg-[var(--surface)] text-xs text-themed-muted">
                              {b.name.charAt(0)}
                            </span>
                          }
                        />
                      ) : (
                        <span className="flex h-6 w-6 items-center justify-center rounded bg-[var(--surface)] text-xs text-themed-muted">
                          {b.name.charAt(0)}
                        </span>
                      )}
                      <span className="text-sm font-medium text-themed">{b.name}</span>
                    </label>
                  </li>
                ))}
            </ul>
          )}
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-themed-dim">
            Add more
          </p>
          {openCatalog === null ? (
            <p className="text-sm text-themed-muted">Loading open UGC deals…</p>
          ) : openCatalog.length === 0 ? (
            <p className="text-sm text-themed-muted">No open UGC deals right now.</p>
          ) : (
            <div className="space-y-2">
              <Input
                type="search"
                value={catalogQuery}
                onChange={(e) => setCatalogQuery(e.target.value)}
                placeholder="Search by UGC deal, brand, or niche"
              />
              {(() => {
                const selectedKeys = new Set(selectedDeals.map((s) => s.key));
                const selectedNames = new Set(
                  selectedDeals.map((s) => s.name.trim().toLowerCase()),
                );
                const remaining = filterOpenUgcDeals(openCatalog, catalogQuery).filter(
                  (d) => {
                    const b = openDealToBrand(d);
                    return (
                      !selectedKeys.has(b.key) &&
                      !selectedNames.has(b.name.trim().toLowerCase())
                    );
                  },
                );
                if (remaining.length === 0) {
                  return (
                    <p className="text-sm text-themed-muted">
                      {catalogQuery.trim()
                        ? `No UGC deals match "${catalogQuery.trim()}".`
                        : "Every open UGC deal is already on your list."}
                    </p>
                  );
                }
                return remaining.map((d) => {
                  const brand = openDealToBrand(d);
                  return (
                    <div
                      key={d.id}
                      className="flex items-center gap-3 rounded-xl border border-themed bg-[var(--surface-secondary)] px-3 py-2"
                    >
                      {brand.logoUrl ? (
                        <ImageWithFallback
                          src={brand.logoUrl}
                          alt=""
                          className="h-6 w-6 rounded object-cover"
                          fallback={
                            <span className="flex h-6 w-6 items-center justify-center rounded bg-[var(--surface)] text-xs text-themed-muted">
                              {brand.name.charAt(0)}
                            </span>
                          }
                        />
                      ) : (
                        <span className="flex h-6 w-6 items-center justify-center rounded bg-[var(--surface)] text-xs text-themed-muted">
                          {brand.name.charAt(0)}
                        </span>
                      )}
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-themed">
                        {brand.name}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          setSelectedDeals((prev) =>
                            prev.some((s) => s.key === brand.key)
                              ? prev
                              : [...prev, brand],
                          )
                        }
                      >
                        <Plus className="mr-1 h-3.5 w-3.5" />
                        Add
                      </Button>
                    </div>
                  );
                });
              })()}
            </div>
          )}
        </Card>

        <Card className="p-4">
          <SettingsCardHeader
            icon={EyeOff}
            title="Visibility"
            description="Your portfolio is shown in the public creator marketplace by default, so brands can discover you. Turn this on to hide yourself."
          />
          <Toggle
            checked={hidden}
            onChange={setHidden}
            label="Hide me from the marketplace"
            description="When on, you won't appear in the directory and your public portfolio page won't be visible."
          />
          {hidden && (
            <div className="mt-4 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] p-4">
              <p className="text-sm text-themed">
                You&apos;re hidden. Your public portfolio
                {data.slug ? ` (${sharePath(data.slug)})` : ""} isn&apos;t visible
                and you won&apos;t show up in the directory.
              </p>
            </div>
          )}
        </Card>

        <Card className="p-4">
          <SettingsCardHeader
            icon={SlidersHorizontal}
            title="What brands see"
            description="Turn stats and charts on or off. Defaults are all on."
          />
          <div className="space-y-4">
            <div>
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-themed-dim">
                Stats
              </p>
              <ul className="space-y-3">
                {PORTFOLIO_STAT_KEYS.map((key) => (
                  <li key={key}>
                    <Toggle
                      checked={display.stats[key]}
                      onChange={(next) =>
                        setDisplay((prev) => ({
                          ...prev,
                          stats: { ...prev.stats, [key]: next },
                        }))
                      }
                      label={PORTFOLIO_STAT_LABELS[key]}
                    />
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-themed-dim">
                Charts
              </p>
              <ul className="space-y-3">
                {PORTFOLIO_CHART_KEYS.map((key) => (
                  <li key={key}>
                    <Toggle
                      checked={display.charts[key]}
                      onChange={(next) =>
                        setDisplay((prev) => ({
                          ...prev,
                          charts: { ...prev.charts, [key]: next },
                        }))
                      }
                      label={PORTFOLIO_CHART_LABELS[key]}
                    />
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Card>

      </SettingsColumns>

      {preview && (
        <Card className="p-4">
          <SettingsCardHeader
            icon={BarChart3}
            title="Live preview"
            description="Your stats and work are pulled live from your connected accounts. This is what brands see."
          />
          <div className="flex flex-wrap gap-6">
            {display.stats.totalViews && (
              <PreviewStat label="Total views" value={fmtCompact(preview.totalViews)} />
            )}
            {display.stats.campaignViews && (
              <PreviewStat
                label="UGC Deal views"
                value={fmtCompact(preview.campaignViews)}
              />
            )}
            {display.stats.videos && (
              <PreviewStat label="Videos" value={fmtCompact(preview.videoCount)} />
            )}
            {display.stats.followers && (
              <PreviewStat label="Followers" value={fmtCompact(preview.followers)} />
            )}
            {display.stats.engagement && (
              <PreviewStat
                label="Engagement"
                value={formatEngagementRate(preview.engagementRate)}
              />
            )}
          </div>
          <section
            id="connect"
            className="mt-4 rounded-xl border border-themed surface-card p-6"
          >
            <h3 className="text-2xl font-medium tracking-tight text-themed">
              Connect with me
            </h3>
            <p className="mt-4 text-base text-themed">
              <span className="mr-2 text-themed-muted">Email</span>
              {publicEmail.trim() ? (
                <a
                  href={`mailto:${publicEmail.trim()}`}
                  className="font-medium text-[var(--color-primary)] underline underline-offset-4"
                >
                  {publicEmail.trim()}
                </a>
              ) : (
                <span className="text-themed-muted">
                  Add a public contact email to show Connect with me.
                </span>
              )}
            </p>
          </section>
        </Card>
      )}

      <div className="flex items-center gap-4">
        <Button size="sm" type="button" onClick={save} isLoading={saving} disabled={saving}>
          Save portfolio
        </Button>
        {msg?.type === "success" && (
          <span className="text-sm text-[var(--color-success)]">{msg.text}</span>
        )}
        {msg?.type === "error" && (
          <span className="text-sm text-[var(--color-danger)]">{msg.text}</span>
        )}
      </div>
    </SettingsStack>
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
    <label className="block min-w-0">
      <span className="mb-1.5 block text-sm text-themed-muted">{label}</span>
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
