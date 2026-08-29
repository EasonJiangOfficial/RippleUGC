"use client";

/**
 * Callers: app/dashboard/portfolio/page.tsx, ProfileEditor.test.tsx,
 * CreatorPortfolioEditorHarness. API: GET/PUT /api/portfolio/profile.
 * Owner: two packed stacks inside SettingsColumns (Card p-4, space-y-4).
 * Left: Basics, Niches, Share link, Live preview. Right: UGC Deal(s),
 * Visibility, What brands see. Live preview stays in the left stack so
 * the toggle column cannot open a hole under Share link.
 * Keep every field already shipped: display name, headline, bio, public
 * contact email, niches chips, brand pickers from open UGC Deals,
 * View Portfolio top-right, full share URL + copy.
 */
import { useEffect, useState, type ReactNode } from "react";
import {
  BarChart3,
  Building2,
  ChevronLeft,
  ChevronRight,
  EyeOff,
  Link2,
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
  buildBrandPickerRows,
  defaultCheckedBrandKeys,
  filterBrandPickerRows,
  paginateBrandPickerRows,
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
  const [brandPage, setBrandPage] = useState(1);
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
    const checkedKeys = new Set(
      defaultCheckedBrandKeys(
        d.pool.brands,
        d.settings.curation.hiddenBrandIds ?? [],
        extras,
      ),
    );
    const byKey = new Map<string, MarketplaceBrand>();
    for (const b of d.pool.brands) {
      if (checkedKeys.has(b.key)) byKey.set(b.key, b);
    }
    for (const b of extras) {
      if (checkedKeys.has(b.key) && !byKey.has(b.key)) byKey.set(b.key, b);
    }
    setSelectedDeals([...byKey.values()]);
    setBrandPage(1);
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
  const pickerRows = buildBrandPickerRows(data.pool.brands, openCatalog ?? []);
  const filteredRows = filterBrandPickerRows(pickerRows, catalogQuery);
  const pagedBrands = paginateBrandPickerRows(filteredRows, brandPage);
  if (pagedBrands.page !== brandPage) setBrandPage(pagedBrands.page);

  function toggleBrand(row: (typeof pickerRows)[number]) {
    setSelectedDeals((prev) => {
      const checked = prev.some((s) => s.key === row.key);
      if (checked) return prev.filter((s) => s.key !== row.key);
      return [
        ...prev,
        {
          key: row.key,
          name: row.name,
          logoUrl: row.logoUrl,
          websiteUrl: row.websiteUrl,
        },
      ];
    });
  }

  return (
    <SettingsStack data-testid="portfolio-settings">
      <header className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-heading-3 text-themed">Portfolio</h1>
          <p className="mt-1.5 text-body-sm text-themed-muted">
            Edit how brands see you.
          </p>
        </div>
        {/* ⚠️ `!hidden` IS LOAD-BEARING. `/portfolio/<slug>` 404s for a hidden
            creator — `resolveCreatorBySlug` filters `marketplaceHidden: false`
            with NO session, so there is no owner bypass and the page 404s for
            the creator themselves too. Rendering this button while hidden
            offered the one person who WILL click it a link to their own 404,
            and contradicted the warning three cards down that says "nothing
            links to it". */}
        {shareUrl && !hidden && (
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
        <div
          data-testid="portfolio-settings-basics-column"
          className="space-y-4"
        >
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
                maxLength={1000}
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

        {/* Hidden ⇒ no share card either: handing a brand this URL sends them
            to a 404. Same reason as the header button above. */}
        {data.slug && shareUrl && !hidden && (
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

        {preview && (
          <Card className="p-4" data-testid="portfolio-live-preview">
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
        </div>

        <div
          data-testid="portfolio-settings-toggles-column"
          className="space-y-4"
        >
        <Card className="p-4" data-testid="portfolio-ugc-deals">
          <SettingsCardHeader
            icon={Building2}
            meaning="brand"
            title="UGC Deal(s)"
            description="Deals you join or create show here automatically. Uncheck to hide one from your public portfolio. Open UGC Deal(s) start unchecked until you pick them."
          />
          {pickerRows.length === 0 && openCatalog === null ? (
            <p className="text-sm text-themed-muted">Loading open UGC Deal(s)…</p>
          ) : pickerRows.length === 0 ? (
            <p className="text-sm text-themed-muted">
              No UGC Deal(s) on your account yet. Join or create one and it will show
              here. You can also search open UGC Deal(s) below.
            </p>
          ) : (
            <div className="space-y-3">
              <Input
                type="search"
                value={catalogQuery}
                onChange={(e) => {
                  setCatalogQuery(e.target.value);
                  setBrandPage(1);
                }}
                placeholder="Search by UGC deal, brand, or niche"
                aria-label="Search UGC Deal(s)"
              />
              {filteredRows.length === 0 ? (
                <p className="text-sm text-themed-muted">
                  {catalogQuery.trim()
                    ? `No UGC Deal(s) match "${catalogQuery.trim()}".`
                    : "No UGC Deal(s) on your account yet."}
                </p>
              ) : (
                <>
                  <ul className="space-y-2">
                    {pagedBrands.items.map((b) => {
                      const checked = selectedDeals.some((s) => s.key === b.key);
                      return (
                        <li key={b.key}>
                          <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-themed bg-[var(--surface-secondary)] px-3 py-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleBrand(b)}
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
                  </ul>
                  {pagedBrands.pageCount > 1 && (
                    <div className="flex items-center justify-center gap-3">
                      <button
                        type="button"
                        onClick={() => setBrandPage((p) => Math.max(1, p - 1))}
                        disabled={pagedBrands.page === 1}
                        aria-label="Previous page"
                        className="rounded-full surface-secondary p-2 text-themed-muted transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                      <span className="text-xs font-medium tabular-nums text-themed-muted">
                        Page {pagedBrands.page} of {pagedBrands.pageCount}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setBrandPage((p) => Math.min(pagedBrands.pageCount, p + 1))
                        }
                        disabled={pagedBrands.page === pagedBrands.pageCount}
                        aria-label="Next page"
                        className="rounded-full surface-secondary p-2 text-themed-muted transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </Card>

        <Card className="p-4">
          {/* ⚠️ THERE IS NO PUBLIC CREATOR MARKETPLACE TO BE LISTED IN.
              `app/marketplace/page.tsx` has called `notFound()` since the owner
              took the directory down on 2026-07-17, and the API 404s with it.
              This copy went on promising discovery for another five weeks.
              What `User.marketplaceHidden` STILL genuinely controls is the
              creator's own `/portfolio/<slug>` page (lib/marketplace/public-about.ts
              filters on it) and whether a brand or community roster shows a link
              to it — so that, and only that, is what this card describes.
 */}
          <SettingsCardHeader
            icon={EyeOff}
            title="Visibility"
            description="Your public portfolio page is live by default, and brands you work with see a link to it. Turn this on to take it down."
          />
          {/* ⛔ THE DESCRIPTION DOES NOT SAY "for anyone but you". There is no
              owner bypass anywhere in this path: `getPublicCreatorProfile` →
              `resolveCreatorBySlug` filters `marketplaceHidden: false` with no
              session at all, and app/portfolio/[slug]/page.tsx `notFound()`s on
              a null profile — so a hidden creator 404s on their OWN page. The
              warning below already said "isn't visible to anyone"; this line
              was the half that disagreed. */}
          <Toggle
            checked={hidden}
            onChange={setHidden}
            label="Hide my public portfolio"
            description="When on, your portfolio page stops loading for anyone, and rosters stop linking to it."
          />
          {hidden && (
            <div className="mt-4 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] p-4">
              <p className="text-sm text-themed">
                You&apos;re hidden. Your public portfolio
                {data.slug ? ` (${sharePath(data.slug)})` : ""} isn&apos;t visible
                to anyone, and nothing links to it.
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
        </div>

      </SettingsColumns>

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
