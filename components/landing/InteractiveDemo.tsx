"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { motion, AnimatePresence, useMotionValue, useSpring } from "framer-motion";
import {
  LayoutDashboard,
  Folders,
  DollarSign,
  ListVideo,
  Share2,
  CheckCircle2,
  CalendarClock,
  TrendingUp,
  AlertOctagon,
  Eye,
  Heart,
  MessageCircle,
  Instagram,
  Activity,
  Plus,
  Video,
  ChevronLeft,
  ChevronRight,
  Download,
  RefreshCw,
  Sparkles,
  Scissors,
  CalendarDays,
} from "lucide-react";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

/* ─── Tab config ──────────────────────────────────────────────── */
// Mirrors the real creator sidebar (components/layout/Sidebar.tsx,
// creatorCoreNavigation) — order and labels, not just icons, must stay in
// sync or this mockup goes stale again the next time the nav changes.
//
// ONE DELIBERATE EXCEPTION since 2026-08-08: "Editing" is no longer a nav
// item (the owner moved editing inside Auto Poster), but it is still a
// FEATURE this mockup sells, so the tab stays as a product story with the
// planner's URL under it. Whether a landing-page tab should exist for a
// feature with no nav entry is a marketing call, not a nav-sync bug.
// The LABEL is a catalogue key, not a word: this mockup is on the landing page,
// which renders in five languages. `as const` is what keeps the key literal, so
// a key that is not in lib/i18n/en/landing/demo.ts does not compile.
const TABS = [
  { id: "dashboard", labelKey: "demo.tab.dashboard", icon: LayoutDashboard },
  { id: "deals", labelKey: "demo.tab.deals", icon: Folders },
  { id: "planner", labelKey: "demo.tab.planner", icon: ListVideo },
  { id: "calendar", labelKey: "demo.tab.calendar", icon: CalendarDays },
  { id: "inspiration", labelKey: "demo.tab.inspiration", icon: Sparkles },
  { id: "editing", labelKey: "demo.tab.editing", icon: Scissors },
  { id: "analytics", labelKey: "demo.tab.analytics", icon: LayoutDashboard },
  { id: "finances", labelKey: "demo.tab.finances", icon: DollarSign },
] as const;

type TabId = (typeof TABS)[number]["id"];

// The fake address bar's text, not a link — nothing here navigates.
//
// ⚠️ `editing` NO LONGER HAS A PAGE OF ITS OWN. Owner, 2026-08-08: "editing
// shouldnt be it's own page. this should be built into the plan post flow and
// also the auto poster slideout when I click on a row." /editing is now a
// redirect into Auto Poster, so the URL this mockup shows for the Editing story
// is the URL the feature actually lives at.
const TAB_PATHS: Record<TabId, string> = {
  dashboard: "/dashboard",
  deals: "/campaigns",
  planner: "/posts/create",
  // There is no `/calendar` route. The calendar is a VIEW inside the Auto
  // Poster's Planner tab (app/posts/create/page.tsx), so the tab links there.
  calendar: "/posts/create?tab=planner",
  inspiration: "/inspiration",
  editing: "/posts/create",
  analytics: "/dashboard",
  finances: "/finances",
};

/* ─── Fake TikTok icon ────────────────────────────────────────── */
function TikTokIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 448 512" fill="currentColor">
      <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
    </svg>
  );
}

/* ─── Mini progress bar ───────────────────────────────────────── */
function MiniBar({ value, max, color }: { value: number; max: number; color: string }) {
  return (
    <div className="h-1.5 rounded-full bg-[var(--surface-secondary)] overflow-hidden">
      <div className="h-full rounded-full" style={{ width: `${(value / max) * 100}%`, backgroundColor: color }} />
    </div>
  );
}

/* ─── Mini area chart (SVG) ───────────────────────────────────── */
function MiniAreaChart({ data, color, gradientId, height = 64 }: { data: number[]; color: string; gradientId: string; height?: number }) {
  const max = Math.max(...data);
  const w = 200;
  const points = data.map((v, i) => ({
    x: (i / (data.length - 1)) * w,
    y: height - (v / max) * (height - 4),
  }));
  const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ");
  const areaPath = `${linePath} L${w},${height} L0,${height} Z`;

  return (
    <svg viewBox={`0 0 ${w} ${height}`} className="w-full" style={{ height }} preserveAspectRatio="none">
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="5%" stopColor={color} stopOpacity={0.3} />
          <stop offset="95%" stopColor={color} stopOpacity={0} />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradientId})`} />
      <path d={linePath} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/* ─── Mini dual area chart ────────────────────────────────────── */
function MiniDualAreaChart({ data1, data2, color1, color2, height = 64 }: { data1: number[]; data2: number[]; color1: string; color2: string; height?: number }) {
  const max = Math.max(...data1, ...data2);
  const w = 200;
  const makePath = (data: number[]) => {
    const pts = data.map((v, i) => ({ x: (i / (data.length - 1)) * w, y: height - (v / max) * (height - 4) }));
    return pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ");
  };
  const line1 = makePath(data1);
  const line2 = makePath(data2);

  return (
    <svg viewBox={`0 0 ${w} ${height}`} className="w-full" style={{ height }} preserveAspectRatio="none">
      <defs>
        <linearGradient id="dg1" x1="0" y1="0" x2="0" y2="1">
          <stop offset="5%" stopColor={color1} stopOpacity={0.3} />
          <stop offset="95%" stopColor={color1} stopOpacity={0} />
        </linearGradient>
        <linearGradient id="dg2" x1="0" y1="0" x2="0" y2="1">
          <stop offset="5%" stopColor={color2} stopOpacity={0.3} />
          <stop offset="95%" stopColor={color2} stopOpacity={0} />
        </linearGradient>
      </defs>
      <path d={`${line1} L${w},${height} L0,${height} Z`} fill="url(#dg1)" />
      <path d={line1} fill="none" stroke={color1} strokeWidth="2" strokeLinecap="round" />
      <path d={`${line2} L${w},${height} L0,${height} Z`} fill="url(#dg2)" />
      <path d={line2} fill="none" stroke={color2} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

/* ════════════════════════════════════════════════════════════════
   DEMO PANELS — each mirrors the actual page's visual structure
   ════════════════════════════════════════════════════════════════ */

function DemoDashboard() {
  const t = useEditorT("landing");
  // The name is a SEPARATELY STYLED span, so the template is split on the
  // literal `{name}` token rather than interpolated. That leaves a translator
  // free to put the name before the greeting, which a fragment would not.
  const [greetBefore, greetAfter = ""] = t("demo.dashboard.greeting").split("{name}");
  return (
    <div className="space-y-3">
      {/* Greeting — matches text-2xl font-bold + font-display italic */}
      <div>
        <div className="text-sm font-bold text-themed">
          {greetBefore}
          {/* i18n-exempt: demo persona name */}
          <span className="font-serif italic" style={{ fontSize: "1.12em" }}>Eason</span>
          {greetAfter}
        </div>
        <p className="text-[10px] text-themed-muted mt-0.5">{t("demo.dashboard.subtitle")}</p>
      </div>

      {/* Quick actions — surface-card with icon + text */}
      <div className="grid grid-cols-3 gap-1.5">
        {([
          { labelKey: "demo.dashboard.action.createPost", subKey: "demo.dashboard.action.createPost.sub", color: "bg-blue-600/10 text-blue-600", icon: Plus },
          { labelKey: "demo.dashboard.action.deals", subKey: "demo.dashboard.action.deals.sub", color: "bg-emerald-500/10 text-emerald-600", icon: Folders },
          { labelKey: "demo.dashboard.action.accounts", subKey: "demo.dashboard.action.accounts.sub", color: "bg-purple-500/10 text-purple-600", icon: Share2 },
        ] as const).map((a) => (
          <div key={a.labelKey} className="bg-white border border-gray-100 rounded-xl p-2.5 flex items-center gap-2 cursor-pointer hover:bg-gray-50/50 transition-colors">
            <div className={`rounded-lg p-1.5 ${a.color}`}>
              <a.icon className="h-2.5 w-2.5" />
            </div>
            <div className="min-w-0">
              <p className="text-[9px] font-medium text-themed">{t(a.labelKey)}</p>
              <p className="text-[7px] text-themed-dim">{t(a.subKey)}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Stat strip — surface-card p-0, divided columns */}
      <div className="bg-white border border-gray-100 rounded-xl overflow-hidden">
        <div className="grid grid-cols-6 divide-x divide-gray-100">
          {([
            { labelKey: "demo.dashboard.stat.posted", value: "47", icon: CheckCircle2, color: "text-[var(--color-success)]" },
            { labelKey: "demo.dashboard.stat.scheduled", value: "12", icon: CalendarClock, color: "text-[var(--color-primary)]" },
            { labelKey: "demo.dashboard.stat.thisWeek", value: "8", icon: TrendingUp, color: "text-[var(--color-primary)]" },
            { labelKey: "demo.dashboard.stat.videos", value: "156", icon: Video, color: "text-[var(--color-primary)]" },
            // The `$` lives in the CATALOGUE with its token, never glued to a
            // value in JSX: interpolation is what bidi-isolates it for Urdu.
            { labelKey: "demo.dashboard.stat.earnings", value: t("demo.money", { amount: "2,840" }), icon: DollarSign, color: "text-[var(--color-warning)]" },
            { labelKey: "demo.dashboard.stat.failed", value: "0", icon: AlertOctagon, color: "text-themed-dim" },
          ] as const).map((s) => {
            const Icon = s.icon;
            return (
              <div key={s.labelKey} className="flex items-center gap-1.5 p-2.5">
                <Icon className={`h-2.5 w-2.5 shrink-0 ${s.color}`} />
                <div className="min-w-0">
                  <p className="text-[7px] text-themed-dim">{t(s.labelKey)}</p>
                  <p className="text-[11px] font-semibold text-themed tabular-nums">{s.value}</p>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Charts row — 3:2 split like actual dashboard */}
      <div className="grid grid-cols-5 gap-2">
        {/* Views by Campaign — LineChart */}
        <div className="col-span-3 bg-white border border-gray-100 rounded-xl p-3">
          <div className="flex items-center justify-between mb-2">
            <div className="text-[9px] font-semibold text-gray-900">{t("demo.dashboard.viewsByDeal")}</div>
            <div className="flex gap-0.5 bg-gray-50 rounded-lg p-0.5">
              {(["demo.range.7d", "demo.range.30d", "demo.range.90d"] as const).map((r, i) => (
                <span key={r} className={`text-[7px] px-1.5 py-0.5 ${i === 1 ? "bg-[var(--accent-fill)] text-white" : "text-themed-dim"}`}>{t(r)}</span>
              ))}
            </div>
          </div>
          <MiniDualAreaChart
            data1={[120, 180, 160, 240, 200, 300, 260, 340, 280, 320, 380, 350]}
            data2={[60, 90, 70, 120, 100, 140, 110, 160, 130, 150, 180, 160]}
            /* --chart-1 is the ramp's Klein anchor, so the trace and its
               legend dot below are the same token in both themes. The second
               series is Instagram's own brand hue (--color-instagram), which
               is a platform identity, not a palette slot. */
            color1="var(--chart-1)"
            color2="var(--color-instagram)"
            height={72}
          />
          <div className="flex items-center gap-3 mt-2 pt-1.5 border-t border-[var(--hairline)]">
            <div className="flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-[var(--chart-1)]" /><span className="text-[7px] text-themed-dim">{t("demo.dealName.summerSkincare")}</span></div>
            <div className="flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-instagram" /><span className="text-[7px] text-themed-dim">{t("demo.dealName.morningRoutine")}</span></div>
          </div>
        </div>

        {/* Right column */}
        <div className="col-span-2 space-y-2">
          {/* Engagement — surface-secondary grid */}
          <div className="bg-white border border-gray-100 rounded-xl p-2.5">
            <div className="text-[9px] font-semibold text-gray-900 mb-2">{t("demo.dashboard.engagement")}</div>
            <div className="grid grid-cols-2 gap-1.5">
              {([
                { icon: Eye, labelKey: "demo.dashboard.engagement.views", val: "24.8K", accent: false },
                { icon: Heart, labelKey: "demo.dashboard.engagement.likes", val: "1,240", accent: false },
                { icon: MessageCircle, labelKey: "demo.dashboard.engagement.comments", val: "89", accent: false },
                { icon: DollarSign, labelKey: "demo.dashboard.engagement.earnings", val: t("demo.money", { amount: "2,840" }), accent: true },
              ] as const).map((e) => (
                <div key={e.labelKey} className="bg-[var(--background)] p-1.5">
                  <div className="flex items-center gap-1 mb-0.5">
                    <e.icon className={`h-2 w-2 ${e.accent ? "text-[var(--color-warning)]" : "text-themed-dim"}`} />
                    <span className={`text-[7px] ${e.accent ? "text-[var(--color-warning)]" : "text-themed-dim"}`}>{t(e.labelKey)}</span>
                  </div>
                  <p className={`text-[11px] font-semibold tabular-nums ${e.accent ? "text-[var(--color-warning)]" : "text-themed"}`}>{e.val}</p>
                </div>
              ))}
            </div>
          </div>
          {/* Views by Platform — progress bars */}
          <div className="bg-white border border-gray-100 rounded-xl p-2.5">
            <div className="text-[9px] font-semibold text-gray-900 mb-2">{t("demo.dashboard.viewsByPlatform")}</div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[8px]">
                <div className="flex items-center gap-1"><Instagram className="h-2.5 w-2.5 text-instagram" />{/* i18n-exempt: brand name */}<span className="text-themed">Instagram</span></div>
                <span className="font-semibold text-themed tabular-nums">18.2K</span>
              </div>
              <MiniBar value={18200} max={24800} color="var(--color-instagram)" />
              <div className="flex items-center justify-between text-[8px] mt-1">
                <div className="flex items-center gap-1"><TikTokIcon className="h-2.5 w-2.5 text-themed" />{/* i18n-exempt: brand name */}<span className="text-themed">TikTok</span></div>
                <span className="font-semibold text-themed tabular-nums">6.6K</span>
              </div>
              {/* --chart-tiktok, not TikTok's #00f2ea neon: globals.css keeps a
                  deep slate-cyan for exactly this case ("tuned for chart
                  legibility, to avoid glare"). --color-tiktok is the glyph
                  colour and flips black/white, which reads as "no data" beside
                  a coloured bar. */}
              <MiniBar value={6600} max={24800} color="var(--chart-tiktok)" />
            </div>
          </div>
        </div>
      </div>

      {/* Recent activity — GlassCard style */}
      <div className="bg-white border border-gray-100 rounded-xl p-3">
        <div className="flex items-center gap-1.5 mb-2">
          <Activity className="h-2.5 w-2.5 text-themed-dim" />
          <div className="text-[9px] font-semibold text-themed">{t("demo.dashboard.recentActivity")}</div>
        </div>
        <div className="space-y-1">
          {([
            { descKey: "demo.post.morningRoutineGrwm", statusKey: "demo.status.published", time: t("demo.dashboard.time.hoursAgo", { count: 2 }), platform: "ig" },
            { descKey: "demo.post.newSerumReview", statusKey: "demo.status.scheduled", time: t("demo.dashboard.time.tomorrowAt", { time: "9:00 AM" }), platform: "tt" },
            { descKey: "demo.post.dateNightHaul", statusKey: "demo.status.published", time: t("demo.dashboard.time.hoursAgo", { count: 5 }), platform: "ig" },
          ] as const).map((p) => (
            <div key={p.descKey} className="flex items-center gap-2 p-1.5 hover:bg-[var(--surface-hover)] transition-colors">
              <div className="w-6 h-6 bg-[var(--surface-secondary)] shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-[8px] text-themed font-medium truncate">{t(p.descKey)}</p>
                <p className="text-[7px] text-themed-dim">{p.time}</p>
              </div>
              <div className="flex items-center gap-1">
                {p.platform === "ig" ? <Instagram className="h-2.5 w-2.5 text-instagram" /> : <TikTokIcon className="h-2.5 w-2.5 text-themed" />}
                <span className={`text-[7px] px-1.5 py-0.5 rounded-full font-medium ${
                  p.statusKey === "demo.status.published" ? "bg-[var(--surface-secondary)] text-[var(--color-success)]" : "bg-[var(--sel)] text-[var(--color-primary)]"
                }`}>{t(p.statusKey)}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DemoCampaigns() {
  const t = useEditorT("landing");
  const igData = [2, 1, 3, 2, 4, 3, 5, 4, 6, 5, 7, 5];
  const ttData = [1, 2, 1, 3, 2, 4, 2, 3, 4, 3, 5, 4];

  // i18n-exempt: the `name` fields under `accounts` are simulated social handles
  const campaigns = [
    { nameKey: "demo.dealName.summerSkincare", color: "#2563eb", posts: 8, accounts: [{ platform: "ig", name: "brandstudio" }, { platform: "tt", name: "brandstudio" }] },
    { nameKey: "demo.dealName.morningRoutine", color: "#8b5cf6", posts: 12, accounts: [{ platform: "ig", name: "myshop" }] },
    { nameKey: "demo.dealName.productReviews", color: "#10b981", posts: 5, accounts: [{ platform: "tt", name: "collab.co" }, { platform: "ig", name: "collab.co" }] },
  ] as const;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-sm font-bold text-gray-900">{t("demo.tab.deals")}</div>
          <p className="text-[9px] text-gray-400 mt-0.5">{t("demo.deals.subtitle")}</p>
        </div>
        <button className="flex items-center gap-0.5 bg-blue-600 text-white rounded-lg px-2 py-1 text-[7px] font-medium">
          <Plus className="w-2 h-2" /> {t("demo.deals.new")}
        </button>
      </div>

      <p className="text-[7px] text-gray-400 font-medium">{t("demo.deals.used", { used: 3, limit: 5 })}</p>

      {/* Analytics card */}
      <div className="bg-white border border-gray-100 rounded-xl p-2.5 space-y-2">
        <div className="grid grid-cols-4 gap-1">
          {([
            { labelKey: "demo.deals.stat.totalVideos", label: null, value: "62", icon: Video, color: "text-violet-500" },
            { labelKey: "demo.deals.stat.published", label: null, value: "47", icon: CheckCircle2, color: "text-emerald-500" },
            // i18n-exempt: brand names
            { labelKey: null, label: "Instagram", value: "35", icon: Instagram, color: "text-pink-500" },
            { labelKey: null, label: "TikTok", value: "27", icon: TikTokIcon, color: "text-gray-700" },
          ] as const).map((s) => {
            const Icon = s.icon as React.ComponentType<{ className?: string }>;
            return (
              <div key={s.labelKey ?? s.label} className="bg-gray-50 rounded-lg p-1.5 flex items-center gap-1">
                <Icon className={`w-2.5 h-2.5 shrink-0 ${s.color}`} />
                <div>
                  <p className="text-[7px] text-gray-400">{s.labelKey ? t(s.labelKey) : s.label}</p>
                  <p className="text-[10px] font-semibold text-gray-900 tabular-nums">{s.value}</p>
                </div>
              </div>
            );
          })}
        </div>
        <div className="flex items-center justify-between">
          <p className="text-[8px] font-semibold text-gray-500 uppercase tracking-wide">{t("demo.deals.postActivity")}</p>
          <div className="flex gap-1">
            <div className="flex gap-0.5 p-0.5 bg-gray-100 rounded-md">
              {/* i18n-exempt: IG and TT are platform brand abbreviations */}
              {[t("demo.filter.all"), "IG", "TT"].map((p, i) => (
                <span key={p} className={`px-1 py-0.5 rounded text-[7px] font-medium ${i === 0 ? "bg-white text-gray-900 shadow-sm" : "text-gray-400"}`}>{p}</span>
              ))}
            </div>
            <div className="flex gap-0.5 p-0.5 bg-gray-100 rounded-md">
              {(["demo.range.7d", "demo.range.30d", "demo.range.90d"] as const).map((r, i) => (
                <span key={r} className={`px-1 py-0.5 rounded text-[7px] font-medium ${i === 1 ? "bg-white text-gray-900 shadow-sm" : "text-gray-400"}`}>{t(r)}</span>
              ))}
            </div>
          </div>
        </div>
        <MiniDualAreaChart data1={igData} data2={ttData} color1="#E1306C" color2="#00f2ea" height={48} />
        <div className="flex items-center gap-3 pt-1 border-t border-gray-50">
          <div className="flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-[#E1306C]" />{/* i18n-exempt: brand name */}<span className="text-[7px] text-gray-400">Instagram</span></div>
          <div className="flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-[#00f2ea]" />{/* i18n-exempt: brand name */}<span className="text-[7px] text-gray-400">TikTok</span></div>
        </div>
      </div>

      {/* Campaign grid */}
      <div>
        <p className="text-[9px] font-semibold text-gray-500 mb-1.5">{t("demo.deals.yours")}</p>
        <div className="grid grid-cols-3 gap-1.5">
          {campaigns.map((c) => (
            <div key={c.nameKey} className="bg-white border border-gray-100 rounded-xl p-2 cursor-pointer hover:border-gray-200 transition-colors">
              <div className="w-full h-0.5 rounded-full mb-2" style={{ backgroundColor: c.color }} />
              <p className="text-[9px] font-bold text-gray-900 truncate">{t(c.nameKey)}</p>
              <div className="flex items-center gap-0.5 mt-1 mb-1.5">
                <CalendarClock className="w-2 h-2 text-blue-400" />
                <span className="text-[7px] text-gray-400">{t("demo.scheduledCount", { count: c.posts })}</span>
              </div>
              <div className="flex flex-wrap gap-0.5">
                {c.accounts.map((a) => (
                  <div key={a.name + a.platform} className="flex items-center gap-0.5 bg-gray-50 rounded-full px-1 py-0.5">
                    {a.platform === "ig" ? <Instagram className="w-1.5 h-1.5 text-pink-500" /> : <TikTokIcon className="w-1.5 h-1.5 text-gray-700" />}
                    {/* i18n-exempt: simulated account handle */}
                    <span className="text-[6px] text-gray-500 truncate max-w-[30px]">@{a.name}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DemoInspiration() {
  const t = useEditorT("landing");
  // i18n-exempt: `name` is a simulated account handle; `views` is a metric
  const creators = [
    { name: "@skincare.sarah", nicheKey: "demo.inspiration.niche.skincare", views: "1.2M", platform: "ig" },
    { name: "@dailygrwm", nicheKey: "demo.inspiration.niche.beauty", views: "890K", platform: "tt" },
    { name: "@haulqueen", nicheKey: "demo.inspiration.niche.fashion", views: "2.4M", platform: "ig" },
  ] as const;
  const formats = [
    "demo.inspiration.format.grwm",
    "demo.inspiration.format.unboxing",
    "demo.inspiration.format.dayInMyLife",
    "demo.inspiration.format.productReview",
  ] as const;

  return (
    <div className="space-y-3">
      <div>
        <div className="text-sm font-bold text-themed">{t("demo.tab.inspiration")}</div>
        <p className="text-[9px] text-themed-dim mt-0.5">{t("demo.inspiration.subtitle")}</p>
      </div>

      {/* Research agent */}
      <div className="bg-[var(--sel)] p-2.5 flex items-center gap-2">
        <div className="p-1.5 bg-[var(--accent-fill)] text-white shrink-0">
          <Sparkles className="h-2.5 w-2.5" />
        </div>
        <div className="min-w-0">
          <p className="text-[9px] font-semibold text-[var(--color-primary)]">{t("demo.inspiration.agent")}</p>
          <p className="text-[7px] text-themed-dim">{t("demo.inspiration.agentQuery")}</p>
        </div>
      </div>

      {/* Trending formats */}
      <div className="bg-[var(--surface)] border border-[var(--hairline)] p-2.5">
        <div className="text-[9px] font-semibold text-themed mb-1.5">{t("demo.inspiration.trendingFormats")}</div>
        <div className="flex flex-wrap gap-1">
          {formats.map((f) => (
            <span key={f} className="text-[7px] px-1.5 py-0.5 border border-[var(--hairline)] text-themed-muted">{t(f)}</span>
          ))}
        </div>
      </div>

      {/* Popular creators */}
      <div>
        <p className="text-[9px] font-semibold text-themed-muted mb-1.5">{t("demo.inspiration.popular")}</p>
        <div className="space-y-1">
          {creators.map((c) => (
            <div key={c.name} className="flex items-center gap-2 bg-[var(--surface)] border border-[var(--hairline)] p-1.5">
              <div className="w-6 h-6 bg-[var(--surface-secondary)] shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-[8px] font-medium text-themed truncate">{c.name}</p>
                <p className="text-[7px] text-themed-dim">{t(c.nicheKey)}</p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <span className="text-[7px] text-themed-dim tabular-nums">{c.views}</span>
                {c.platform === "ig" ? <Instagram className="h-2.5 w-2.5 text-instagram" /> : <TikTokIcon className="h-2.5 w-2.5 text-themed" />}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DemoPostPlanner() {
  const t = useEditorT("landing");
  /* Campaign identity dots — arbitrary, separable series colours, which is
     exactly what --chart-N is for. "Morning Routine" was #3E64D4: a copy of
     the V2.1 --chart-2 navy step, a colour V2.2 no longer has anywhere. */
  const campaigns = [
    { nameKey: "demo.dealName.summerSkincare", color: "var(--chart-1)" },
    { nameKey: "demo.dealName.morningRoutine", color: "var(--chart-2)" },
    { nameKey: "demo.dealName.dateNightLooks", color: "var(--chart-4)" },
  ] as const;
  const days = [
    "demo.day.mon",
    "demo.day.tue",
    "demo.day.wed",
    "demo.day.thu",
    "demo.day.fri",
    "demo.day.sat",
    "demo.day.sun",
  ] as const;
  const grid: ("published" | "scheduled" | "empty")[][][] = [
    [["published", "published"], ["published", "scheduled"], ["scheduled", "empty"], ["scheduled", "scheduled"], ["empty", "empty"], ["scheduled", "empty"], ["empty", "empty"]],
    [["published"], ["published"], ["scheduled"], ["scheduled"], ["empty"], ["empty"], ["empty"]],
    [["published"], ["empty"], ["scheduled"], ["empty"], ["scheduled"], ["empty"], ["empty"]],
  ];

  return (
    <div className="space-y-3">
      <div>
        <div className="text-sm font-bold text-themed">{t("demo.tab.planner")}</div>
        <p className="text-[10px] text-themed-muted">{t("demo.planner.subtitle")}</p>
      </div>

      {/* Upload counter */}
      <div className="bg-white border border-gray-100 rounded-xl p-2.5">
        <div className="flex items-center justify-between mb-1.5">
          <div className="flex items-center gap-1.5">
            <Video className="h-2.5 w-2.5 text-[var(--color-primary)]" />
            <span className="text-[9px] font-medium text-themed">{t("demo.planner.videosToday")}</span>
          </div>
          <span className="text-[10px] font-semibold text-themed tabular-nums">3<span className="text-themed-dim font-normal">/25</span></span>
        </div>
        <div className="h-1.5 rounded-full bg-[var(--surface-secondary)] overflow-hidden">
          <div className="h-full rounded-full bg-[var(--accent-fill)]" style={{ width: "12%" }} />
        </div>
      </div>

      {/* Performance chart */}
      <div className="bg-white border border-gray-100 rounded-xl p-2.5">
        <div className="flex items-center justify-between mb-1.5">
          <div className="text-[9px] font-semibold text-themed">{t("demo.planner.performance")}</div>
          <div className="flex gap-0.5 bg-[var(--background)] p-0.5">
            {(["demo.range.7d", "demo.range.30d", "demo.range.90d"] as const).map((r, i) => (
              <span key={r} className={`text-[7px] px-1.5 py-0.5 ${i === 0 ? "bg-[var(--accent-fill)] text-white" : "text-themed-dim"}`}>{t(r)}</span>
            ))}
          </div>
        </div>
        <MiniAreaChart data={[12, 18, 14, 22, 19, 28, 24, 31, 27, 35, 30, 38]} color="var(--color-success)" gradientId="plannerPerf" height={48} />
        <div className="flex items-center gap-3 mt-1.5 pt-1.5 border-t border-[var(--hairline)]">
          <div className="flex items-center gap-1"><CheckCircle2 className="h-2 w-2 text-[var(--color-success)]" /><span className="text-[7px] text-themed-dim">{t("demo.planner.publishedThisWeek", { count: 38 })}</span></div>
          <div className="flex items-center gap-1"><CalendarClock className="h-2 w-2 text-[var(--color-primary)]" /><span className="text-[7px] text-themed-dim">{t("demo.scheduledCount", { count: 12 })}</span></div>
        </div>
      </div>

      {/* Notion-style planner grid */}
      <div className="bg-white border border-gray-100 rounded-xl overflow-hidden">
        <div className="grid border-b border-gray-100" style={{ gridTemplateColumns: "72px repeat(7, 1fr)" }}>
          <div className="px-2 py-1.5 border-e border-gray-100"><span className="text-[7px] text-gray-400 font-medium">{t("demo.planner.dealColumn")}</span></div>
          {days.map((d) => (
            <div key={d} className="px-1 py-1.5 text-center border-e border-[var(--hairline)] last:border-e-0">
              <span className="text-[7px] font-medium text-themed-muted">{t(d)}</span>
            </div>
          ))}
        </div>
        {campaigns.map((campaign, ci) => (
          <div key={campaign.nameKey} className="grid border-b border-[var(--hairline)] last:border-b-0" style={{ gridTemplateColumns: "72px repeat(7, 1fr)" }}>
            <div className="px-2 py-2 border-e border-[var(--hairline)] flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: campaign.color }} />
              <span className="text-[7px] font-medium text-themed truncate">{t(campaign.nameKey)}</span>
            </div>
            {days.map((d, di) => (
              <div key={d} className="px-0.5 py-1.5 border-e border-[var(--hairline)] last:border-e-0 flex flex-col gap-0.5 items-stretch justify-center min-h-[28px]">
                {grid[ci][di].map((status, si) =>
                  status === "published" ? (
                    <div key={si} className="px-1 py-0.5 flex items-center gap-0.5" style={{ backgroundColor: `${campaign.color}20` }}>
                      <span className="w-1 h-1 rounded-full" style={{ backgroundColor: campaign.color }} />
                      <span className="text-[6px] font-medium" style={{ color: campaign.color }}>{t("demo.planner.done")}</span>
                    </div>
                  ) : status === "scheduled" ? (
                    <div key={si} className="px-1 py-0.5 flex items-center gap-0.5 border" style={{ borderColor: `${campaign.color}40`, backgroundColor: `${campaign.color}08` }}>
                      <span className="w-1 h-1 rounded-full opacity-50" style={{ backgroundColor: campaign.color }} />
                      <span className="text-[6px] opacity-70" style={{ color: campaign.color }}>{t("demo.planner.sched")}</span>
                    </div>
                  ) : (
                    <div key={si} className="px-1 py-0.5 flex items-center gap-0.5 border border-dashed border-[var(--hairline)]">
                      <Plus className="w-1.5 h-1.5 text-themed-dim" />
                    </div>
                  )
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function DemoCalendar() {
  const t = useEditorT("landing");
  const OFFSET = 3; // April 2026 starts on Wednesday
  const DAYS_IN_MONTH = 30;
  const totalCells = Math.ceil((OFFSET + DAYS_IN_MONTH) / 7) * 7;
  const cells: (number | null)[] = [
    ...Array(OFFSET).fill(null),
    ...Array.from({ length: DAYS_IN_MONTH }, (_, i) => i + 1),
    ...Array(totalCells - OFFSET - DAYS_IN_MONTH).fill(null),
  ];

  const postsByDay: Record<number, { status: string; platform: string }[]> = {
    2: [{ status: "PUBLISHED", platform: "ig" }],
    3: [{ status: "PUBLISHED", platform: "tt" }],
    5: [{ status: "SCHEDULED", platform: "ig" }, { status: "SCHEDULED", platform: "tt" }],
    7: [{ status: "PUBLISHED", platform: "ig" }],
    9: [{ status: "PUBLISHED", platform: "tt" }],
    10: [{ status: "FAILED", platform: "ig" }],
    12: [{ status: "PUBLISHED", platform: "ig" }, { status: "PUBLISHED", platform: "tt" }],
    14: [{ status: "SCHEDULED", platform: "ig" }],
    16: [{ status: "SCHEDULED", platform: "tt" }],
    17: [{ status: "PUBLISHED", platform: "ig" }],
    19: [{ status: "SCHEDULED", platform: "ig" }, { status: "SCHEDULED", platform: "tt" }],
    21: [{ status: "PUBLISHED", platform: "tt" }],
    23: [{ status: "SCHEDULED", platform: "ig" }],
    26: [{ status: "SCHEDULED", platform: "ig" }, { status: "SCHEDULED", platform: "tt" }],
    28: [{ status: "SCHEDULED", platform: "ig" }],
  };

  const STATUS_DOT: Record<string, string> = {
    PUBLISHED: "bg-emerald-500",
    SCHEDULED: "bg-blue-500",
    FAILED: "bg-red-400",
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-sm font-bold text-gray-900">{t("demo.tab.calendar")}</div>
          <p className="text-[9px] text-gray-500">{t("demo.calendar.subtitle")}</p>
        </div>
        <div className="flex rounded-lg overflow-hidden border border-gray-200">
          {(["demo.calendar.view.month", "demo.calendar.view.week", "demo.calendar.view.day"] as const).map((v, i) => (
            <span key={v} className={`text-[7px] px-1.5 py-0.5 font-medium ${i === 0 ? "bg-blue-50 text-blue-600" : "bg-white text-gray-400"}`}>{t(v)}</span>
          ))}
        </div>
      </div>

      <div className="bg-white border border-gray-100 rounded-xl p-2.5">
        <div className="flex items-center justify-between mb-2">
          <ChevronLeft className="h-3 w-3 text-gray-400" />
          <span className="text-[10px] font-semibold text-gray-900">{t("demo.calendar.monthLabel")}</span>
          <ChevronRight className="h-3 w-3 text-gray-400" />
        </div>
        <div className="grid grid-cols-7 mb-1">
          {(["demo.day.sun", "demo.day.mon", "demo.day.tue", "demo.day.wed", "demo.day.thu", "demo.day.fri", "demo.day.sat"] as const).map((d) => (
            <div key={d} className="text-[7px] text-gray-400 text-center font-medium py-0.5">{t(d)}</div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-px">
          {cells.map((day, i) => {
            const isToday = day === 5;
            const dayPosts = day ? (postsByDay[day] ?? []) : [];
            return (
              <div key={i} className={`aspect-square rounded flex flex-col items-center pt-0.5 ${isToday ? "bg-blue-50 ring-1 ring-blue-200" : day ? "hover:bg-gray-50" : ""}`}>
                {day && (
                  <>
                    <span className={`text-[7px] leading-none ${isToday ? "text-blue-600 font-bold" : "text-gray-700"}`}>{day}</span>
                    {dayPosts.length > 0 && (
                      <div className="flex gap-px mt-auto mb-px">
                        {dayPosts.map((p, pi) => (
                          <span key={pi} className={`w-1 h-1 rounded-full ${STATUS_DOT[p.status] ?? "bg-blue-500"}`} />
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
        <div className="flex items-center gap-2.5 mt-2 pt-1.5 border-t border-gray-100">
          {([
            { status: "PUBLISHED", key: "demo.status.published" },
            { status: "SCHEDULED", key: "demo.status.scheduled" },
            { status: "FAILED", key: "demo.status.failed" },
          ] as const).map((s) => (
            <div key={s.status} className="flex items-center gap-1">
              <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[s.status]}`} />
              <span className="text-[7px] text-gray-400 capitalize">{t(s.key)}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Upcoming posts */}
      <div className="bg-white border border-gray-100 rounded-xl p-2.5">
        <div className="flex items-center gap-1 mb-2">
          <CalendarDays className="w-3 h-3 text-blue-500" />
          <div className="text-[9px] font-semibold text-gray-900">{t("demo.calendar.upcoming")}</div>
        </div>
        <div className="space-y-1">
          {([
            { dateKey: "demo.calendar.upcoming.one.date", descKey: "demo.calendar.upcoming.one.desc", platform: "ig" },
            { dateKey: "demo.calendar.upcoming.two.date", descKey: "demo.calendar.upcoming.two.desc", platform: "tt" },
            { dateKey: "demo.calendar.upcoming.three.date", descKey: "demo.post.dateNightHaul", platform: "ig" },
          ] as const).map((p) => (
            <div key={p.descKey} className="flex items-center gap-1.5 p-1 rounded-lg bg-gray-50/70">
              <div className="w-4 h-4 rounded-md bg-blue-600/10 border border-blue-600/20 flex items-center justify-center shrink-0">
                <Video className="w-2 h-2 text-blue-500" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[8px] font-medium text-gray-900 truncate">{t(p.descKey)}</p>
                <p className="text-[7px] text-gray-400">{t(p.dateKey)}</p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <span className="text-[6px] px-1 py-px rounded font-medium bg-blue-600/10 text-blue-600">{t("demo.status.scheduledBadge")}</span>
                {p.platform === "ig" ? <Instagram className="w-2.5 h-2.5 text-pink-500" /> : <TikTokIcon className="w-2.5 h-2.5 text-gray-900" />}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DemoEditing() {
  const t = useEditorT("landing");
  const requests = [
    { descKey: "demo.editing.request.one", statusKey: "demo.editing.status.delivered", color: "text-[var(--color-success)]" },
    { descKey: "demo.editing.request.two", statusKey: "demo.editing.status.inProgress", color: "text-[var(--color-primary)]" },
    { descKey: "demo.editing.request.three", statusKey: "demo.editing.status.awaitingCredits", color: "text-[var(--color-warning)]" },
  ] as const;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-sm font-bold text-themed">{t("demo.tab.editing")}</div>
          <p className="text-[9px] text-themed-muted">{t("demo.editing.subtitle")}</p>
        </div>
        <button className="flex items-center gap-0.5 bg-[var(--accent-fill)] text-white px-2 py-1 text-[7px] font-medium">
          <Plus className="w-2 h-2" /> {t("demo.editing.newRequest")}
        </button>
      </div>

      <div className="bg-[var(--surface)] border border-[var(--hairline)] p-2.5 grid grid-cols-3 gap-1.5">
        {([
          { labelKey: "demo.editing.stat.credits", value: "6" },
          { labelKey: "demo.editing.stat.openRequests", value: "2" },
          { labelKey: "demo.editing.stat.delivered", value: "14" },
        ] as const).map((s) => (
          <div key={s.labelKey} className="bg-[var(--background)] p-1.5">
            <p className="text-[7px] text-themed-dim">{t(s.labelKey)}</p>
            <p className="text-[11px] font-semibold text-themed tabular-nums">{s.value}</p>
          </div>
        ))}
      </div>

      <div>
        <p className="text-[9px] font-semibold text-themed-muted mb-1.5">{t("demo.editing.yourRequests")}</p>
        <div className="space-y-1">
          {requests.map((r) => (
            <div key={r.descKey} className="flex items-center gap-2 bg-[var(--surface)] border border-[var(--hairline)] p-1.5">
              <div className="w-6 h-6 bg-[var(--surface-secondary)] flex items-center justify-center shrink-0">
                <Scissors className="w-2.5 h-2.5 text-themed-dim" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[8px] text-themed font-medium truncate">{t(r.descKey)}</p>
              </div>
              <span className={`text-[6px] font-medium uppercase ${r.color}`}>{t(r.statusKey)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DemoFinances() {
  const t = useEditorT("landing");
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-sm font-bold text-gray-900">{t("demo.tab.finances")}</div>
          <p className="text-[9px] text-gray-400 mt-0.5">{t("demo.finances.subtitle")}</p>
        </div>
        <div className="flex gap-1">
          <button className="text-[7px] px-1.5 py-0.5 bg-[var(--background)] border border-[var(--hairline)] text-themed-muted flex items-center gap-0.5"><RefreshCw className="h-2 w-2" /> {t("demo.finances.refreshViews")}</button>
          <button className="text-[7px] px-1.5 py-0.5 bg-[var(--background)] border border-[var(--hairline)] text-themed-muted flex items-center gap-0.5"><Download className="h-2 w-2" /> {t("demo.finances.exportCsv")}</button>
        </div>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-4 gap-1.5">
        {([
          // Every `$` arrives through `demo.money` as an INTERPOLATED token, so
          // `translate()` bidi-isolates it and it stays left of the figure in Urdu.
          { labelKey: "demo.finances.stat.totalEarned", value: t("demo.money", { amount: "2,840.00" }), icon: DollarSign, color: "text-[var(--color-success)]" },
          { labelKey: "demo.finances.stat.thisMonth", value: t("demo.money", { amount: "680.00" }), icon: CalendarDays, color: "text-[var(--color-primary)]" },
          { labelKey: "demo.finances.stat.avgPerVideo", value: t("demo.money", { amount: "18.20" }), icon: TrendingUp, color: "text-[var(--color-primary)]" },
          { labelKey: "demo.deals.stat.totalVideos", value: "156", icon: Video, color: "text-[var(--color-primary)]" },
        ] as const).map((s) => (
          <div key={s.labelKey} className="bg-white border border-gray-100 rounded-xl p-2">
            <div className="flex items-center gap-1 mb-1.5">
              <div className={`p-1 bg-[var(--background)] ${s.color}`}>
                <s.icon className="w-2 h-2" />
              </div>
              <span className="text-[7px] text-themed-dim">{t(s.labelKey)}</span>
            </div>
            <p className="text-[11px] font-bold text-themed">{s.value}</p>
          </div>
        ))}
      </div>

      {/* Earnings chart — real SVG area chart */}
      <div className="bg-white border border-gray-100 rounded-xl p-2.5">
        <div className="text-[9px] font-semibold text-gray-900 mb-2">{t("demo.finances.earningsOverTime")}</div>
        <MiniAreaChart data={[120, 180, 150, 220, 190, 280, 240, 320]} color="#34d399" gradientId="demoEarningsGrad" height={52} />
      </div>

      {/* Filters */}
      <div className="flex items-center gap-1.5">
        <div className="px-1.5 py-0.5 rounded-md bg-gray-50 border border-gray-100"><span className="text-[7px] text-gray-500">{t("demo.finances.filter.allDeals")}</span></div>
        <div className="flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-gray-50 border border-gray-100"><CalendarDays className="w-2 h-2 text-gray-400" /><span className="text-[7px] text-gray-500">{t("demo.finances.filter.allTime")}</span></div>
        <div className="px-1.5 py-0.5 rounded-md bg-gray-50 border border-gray-100"><span className="text-[7px] text-gray-500">{t("demo.finances.filter.mostRecent")}</span></div>
      </div>

      {/* Earnings list */}
      <div className="bg-white border border-gray-100 rounded-xl p-2.5">
        <div className="text-[9px] font-semibold text-gray-900 mb-2">{t("demo.finances.recentEarnings")}</div>
        <div className="space-y-1">
          {([
            { descKey: "demo.post.morningRoutineGrwm", campaignKey: "demo.dealName.summerSkincare", views: "4.2K", earned: t("demo.money", { amount: "32.00" }), platform: "ig" },
            { descKey: "demo.post.newSerumReview", campaignKey: "demo.dealName.summerSkincare", views: "2.8K", earned: t("demo.money", { amount: "24.50" }), platform: "tt" },
            { descKey: "demo.post.dateNightHaul", campaignKey: "demo.dealName.dateNight", views: "6.1K", earned: t("demo.money", { amount: "45.00" }), platform: "ig" },
            { descKey: "demo.post.productComparison", campaignKey: "demo.dealName.productReviews", views: "1.9K", earned: t("demo.money", { amount: "18.00" }), platform: "tt" },
          ] as const).map((e) => (
            <div key={e.descKey} className="flex items-center gap-2 px-1.5 py-1 bg-[var(--surface-secondary)]">
              <div className="w-6 h-6 bg-[var(--surface-secondary)] shrink-0 flex items-center justify-center">
                {e.platform === "ig" ? <Instagram className="w-2.5 h-2.5 text-themed-muted" /> : <TikTokIcon className="w-2 h-2 text-themed-muted" />}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[8px] text-themed font-medium truncate">{t(e.descKey)}</p>
                <p className="text-[7px] text-themed-dim">{t(e.campaignKey)}</p>
              </div>
              <div className="text-end shrink-0">
                <p className="text-[9px] font-bold text-[var(--color-success)]">{e.earned}</p>
                <p className="text-[7px] text-themed-dim flex items-center gap-0.5 justify-end"><Eye className="w-1.5 h-1.5" />{e.views}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════
   REEL WAVE — scroll-driven video cards flowing behind the demo
   ════════════════════════════════════════════════════════════════ */

/* Platform badge fills for the reel wave. Both carry a WHITE glyph, so both
   have to stay dark enough for one in EITHER theme:
   - Instagram keeps its own brand hue (--color-instagram, #E1306C in both
     themes) — a platform identity is not a palette slot.
   - TikTok was #00237E, which is not a TikTok colour at all: it was a copy of
     the V2.1 --chart-3 navy step, a value V2.2 no longer has anywhere.
     --color-tiktok cannot be used here because it flips to white in Night and
     would erase the glyph; --chart-tiktok is a slate-cyan tuned for chart fills
     and only reaches 2.96:1 behind white. TikTok's mark is black-on-white, so
     the badge takes the theme-stable display fill (--loud, white glyph
     18.32:1), which is what the language already spends on instrument chips. */
const IG_BADGE = "var(--color-instagram)";
const TT_BADGE = "var(--loud)";

// Two sets of cards — one per wave path
// i18n-exempt: every `views` value is a simulated metric
const REEL_CARDS_TOP = [
  { platform: "ig", color: IG_BADGE, labelKey: "demo.reel.morningRoutine", views: "24.8K" },
  { platform: "tt", color: TT_BADGE, labelKey: "demo.reel.grwmDateNight", views: "102K" },
  { platform: "ig", color: IG_BADGE, labelKey: "demo.reel.productReview", views: "58.3K" },
  { platform: "tt", color: TT_BADGE, labelKey: "demo.reel.dayInMyLife", views: "312K" },
  { platform: "ig", color: IG_BADGE, labelKey: "demo.reel.skincareHaul", views: "89.1K" },
  { platform: "tt", color: TT_BADGE, labelKey: "demo.reel.studyWithMe", views: "47.2K" },
  { platform: "ig", color: IG_BADGE, labelKey: "demo.reel.outfitInspo", views: "156K" },
  { platform: "tt", color: TT_BADGE, labelKey: "demo.reel.cookingHack", views: "203K" },
] as const;
const REEL_CARDS_BOTTOM = [
  { platform: "tt", color: TT_BADGE, labelKey: "demo.reel.apartmentTour", views: "71.5K" },
  { platform: "ig", color: IG_BADGE, labelKey: "demo.reel.getReady", views: "445K" },
  { platform: "tt", color: TT_BADGE, labelKey: "demo.reel.workoutVlog", views: "33.9K" },
  { platform: "ig", color: IG_BADGE, labelKey: "demo.reel.unboxing", views: "267K" },
  { platform: "tt", color: TT_BADGE, labelKey: "demo.reel.dateNight", views: "189K" },
  { platform: "ig", color: IG_BADGE, labelKey: "demo.reel.haulVideo", views: "92.4K" },
  { platform: "tt", color: TT_BADGE, labelKey: "demo.reel.roomTour", views: "341K" },
  { platform: "ig", color: IG_BADGE, labelKey: "demo.reel.mealPrep", views: "78.6K" },
] as const;

function ReelCard({ reel, elRef }: { reel: typeof REEL_CARDS_TOP[number] | typeof REEL_CARDS_BOTTOM[number]; elRef: (el: HTMLDivElement | null) => void }) {
  const t = useEditorT("landing");
  return (
    <div
      ref={elRef}
      className="absolute"
      style={{
        width: "12vw",
        minWidth: "140px",
        maxWidth: "220px",
        aspectRatio: "9/16",
        // Fluid on purpose: the card itself is 12vw, so a fixed token radius
        // would read chunky at 1440 and square at 390. Allowlisted in
        // __tests__/radius-vocabulary-guard.test.ts.
        borderRadius: "clamp(10px, 1.2vw, 16px)",
        background: `linear-gradient(145deg, ${reel.platform === "ig" ? "#f9f0f3" : "#eef0ff"}, white)`,
        border: `1.5px solid ${reel.platform === "ig" ? "#f0c0d0" : "#c7c9f7"}`,
        boxShadow: "0 8px 32px rgba(0,0,0,0.12)",
        opacity: 0,
        willChange: "transform, opacity",
      }}
    >
      <div className="absolute top-[8%] start-[8%] w-[22%] aspect-square rounded-full flex items-center justify-center" style={{ backgroundColor: reel.color }}>
        {reel.platform === "ig" ? (
          <svg className="w-[60%] h-[60%] text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <rect x="2" y="2" width="20" height="20" rx="5" /><circle cx="12" cy="12" r="5" /><circle cx="18" cy="6" r="1.5" fill="currentColor" stroke="none" />
          </svg>
        ) : (
          <svg className="w-[55%] h-[55%] fill-white" viewBox="0 0 448 512">
            <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
          </svg>
        )}
      </div>
      <div className="absolute inset-0 flex items-center justify-center opacity-15">
        <svg className="w-[30%] h-[30%]" viewBox="0 0 24 24" fill={reel.color}><polygon points="5,3 19,12 5,21" /></svg>
      </div>
      <div className="absolute bottom-0 inset-x-0 px-[10%] py-[5%]">
        <p className="font-semibold text-themed truncate" style={{ fontSize: "clamp(6px, 0.55vw, 10px)" }}>{t(reel.labelKey)}</p>
        <p className="text-themed-dim truncate" style={{ fontSize: "clamp(5px, 0.45vw, 8px)" }}>{t("demo.reel.views", { count: reel.views })}</p>
      </div>
    </div>
  );
}

function ReelWave({ progress }: { progress: number }) {
  const topRefs = useRef<(HTMLDivElement | null)[]>([]);
  const botRefs = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    // Global fade: visible between 5% and 95% progress
    const progressFade = progress < 0.05 ? progress / 0.05 : progress > 0.9 ? (1 - progress) / 0.1 : 1;

    // Center of viewport
    const viewH = window.innerHeight;
    const demoCenter = viewH * 0.5;

    // --- Top wave: left → right, arcs above then through center ---
    const topTotal = REEL_CARDS_TOP.length;
    for (let i = 0; i < topTotal; i++) {
      const card = topRefs.current[i];
      if (!card) continue;
      const phase = i / topTotal;
      const t = (progress * 1.6 - 0.3) + phase * 0.4;
      // Center the path: -5vw to 105vw, symmetric around 50vw
      const x = -5 + t * 110;
      // Wave centered on viewport center, arcs above and below
      const waveY = demoCenter + Math.sin(t * Math.PI * 1.3) * (viewH * 0.3);
      const zDepth = Math.cos(t * Math.PI) * 100;
      const rotZ = Math.sin(t * Math.PI * 1.3) * 10;
      const rotY = (t - 0.5) * -18;
      const edgeFade = t < -0.05 ? 0 : t > 1.05 ? 0 : t < 0.08 ? (t + 0.05) / 0.13 : t > 0.92 ? (1.05 - t) / 0.13 : 1;
      const depthScale = 0.85 + (1 + Math.cos(t * Math.PI)) * 0.15;
      card.style.transform = `translate3d(${x}vw, ${waveY}px, ${zDepth}px) rotateZ(${rotZ}deg) rotateY(${rotY}deg) scale(${depthScale})`;
      card.style.opacity = String(Math.max(0, Math.min(1, edgeFade * progressFade)));
    }

    // --- Bottom wave: right → left, arcs below then through center ---
    const botTotal = REEL_CARDS_BOTTOM.length;
    for (let i = 0; i < botTotal; i++) {
      const card = botRefs.current[i];
      if (!card) continue;
      const phase = i / botTotal;
      const t = (progress * 1.6 - 0.3) + phase * 0.4;
      const x = 105 - t * 110;
      // Opposite wave phase — when top goes up, bottom goes down
      const waveY = demoCenter + Math.sin(t * Math.PI * 1.3 + Math.PI) * (viewH * 0.3);
      const zDepth = Math.cos(t * Math.PI + Math.PI * 0.5) * 100;
      const rotZ = -Math.sin(t * Math.PI * 1.3) * 10;
      const rotY = -(t - 0.5) * 18;
      const edgeFade = t < -0.05 ? 0 : t > 1.05 ? 0 : t < 0.08 ? (t + 0.05) / 0.13 : t > 0.92 ? (1.05 - t) / 0.13 : 1;
      const depthScale = 0.85 + (1 + Math.cos(t * Math.PI + Math.PI * 0.5)) * 0.15;
      card.style.transform = `translate3d(${x}vw, ${waveY}px, ${zDepth}px) rotateZ(${rotZ}deg) rotateY(${rotY}deg) scale(${depthScale})`;
      card.style.opacity = String(Math.max(0, Math.min(1, edgeFade * progressFade)));
    }
  }, [progress]);

  return (
    <div className="fixed inset-0 pointer-events-none" style={{ perspective: "1000px", zIndex: 20 }}>
      {/* Top wave: left to right */}
      {REEL_CARDS_TOP.map((reel, i) => (
        <ReelCard key={`top-${i}`} reel={reel} elRef={(el) => { topRefs.current[i] = el; }} />
      ))}
      {/* Bottom wave: right to left */}
      {REEL_CARDS_BOTTOM.map((reel, i) => (
        <ReelCard key={`bot-${i}`} reel={reel} elRef={(el) => { botRefs.current[i] = el; }} />
      ))}
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════
   MAIN INTERACTIVE DEMO
   ════════════════════════════════════════════════════════════════ */

const SPRING_CONFIG = { stiffness: 150, damping: 20, mass: 0.5 };
const ZOOM_SPRING = { stiffness: 120, damping: 22, mass: 0.6 };

interface InteractiveDemoProps {
  mouseX?: number;
  mouseY?: number;
  onHoverChange?: (hovered: boolean) => void;
}

export function InteractiveDemo({ mouseX = 0, mouseY = 0, onHoverChange }: InteractiveDemoProps) {
  const t = useEditorT("landing");
  const [activeTab, setActiveTab] = useState<TabId>("planner");

  const rotateX = useSpring(useMotionValue(0), SPRING_CONFIG);
  const rotateY = useSpring(useMotionValue(0), SPRING_CONFIG);
  const scale = useSpring(useMotionValue(1), ZOOM_SPRING);
  const translateY = useSpring(useMotionValue(0), ZOOM_SPRING);
  const innerRef = useRef<HTMLDivElement>(null);
  const [reelProgress, setReelProgress] = useState(0);
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    setIsMobile(window.innerWidth < 768);
  }, []);

  // ── Scroll-driven scale + tab cycling ──────────────────────
  const stickyRef = useRef<HTMLDivElement>(null);
  const lastTabIndexRef = useRef(0);

  const updateScroll = useCallback(() => {
    if (isMobile) return;
    const el = stickyRef.current;
    if (!el) return;
    const parent = el.parentElement;
    if (!parent) return;

    const parentRect = parent.getBoundingClientRect();
    const parentH = parent.offsetHeight;
    const viewH = window.innerHeight;

    // How far we've scrolled through the tall wrapper (0 → 1)
    const scrolled = Math.max(0, -parentRect.top);
    const maxScroll = parentH - viewH;
    const rawProgress = Math.max(0, Math.min(1, scrolled / maxScroll));

    // Small dead zone: first 10% of scroll does nothing
    const progress = Math.max(0, (rawProgress - 0.1) / 0.9);

    // Phases: 0-15% scale up, 15-85% hold + cycle tabs, 85-100% scale back down
    let scaleProgress: number;
    if (progress < 0.15) {
      scaleProgress = progress / 0.15;
    } else if (progress > 0.85) {
      scaleProgress = (1 - progress) / 0.15;
    } else {
      scaleProgress = 1;
    }
    // Scale up but never exceed viewport — leave 5vw padding on each side
    const vw = window.innerWidth;
    const demoW = innerRef.current?.offsetWidth ?? vw * 0.55;
    const maxSafeWidth = vw * 0.9; // 5vw padding each side
    const maxSafeScale = maxSafeWidth / demoW;
    const maxExtraScale = Math.min(maxSafeScale - 1, 0.35);
    const targetScale = 1 + scaleProgress * Math.max(0, maxExtraScale);
    scale.set(targetScale);

    // Vertically center the demo in the viewport as it scales up
    // With transformOrigin "center center", the demo's center stays at its natural position.
    // We need to translate so the center aligns with viewport center.
    if (innerRef.current) {
      const demoH = innerRef.current.offsetHeight;
      const stickyTop = viewH * 0.12; // matches top-[12vh]
      // Demo's natural center Y in viewport = stickyTop + demoH/2
      const currentCenterY = stickyTop + demoH / 2;
      // We want it at viewport center
      const targetCenterY = viewH / 2;
      const offsetY = targetCenterY - currentCenterY;
      const easedProgress = 1 - Math.pow(1 - scaleProgress, 3); // cubic ease-out
      translateY.set(easedProgress * offsetY);
    }

    // 3D tilt reduces as we scale up
    const tiltFactor = 1 - scaleProgress;
    rotateX.set(mouseY * -4 * tiltFactor);
    rotateY.set(mouseX * 4 * tiltFactor);

    // Tab cycling: use the middle 70% of scroll for tab changes
    const tabProgress = Math.max(0, Math.min(1, (progress - 0.15) / 0.7));
    const tabIndex = Math.min(TABS.length - 1, Math.floor(tabProgress * TABS.length));
    if (tabIndex !== lastTabIndexRef.current) {
      lastTabIndexRef.current = tabIndex;
      setActiveTab(TABS[tabIndex].id);
    }

    onHoverChange?.(scaleProgress > 0.3);
    setReelProgress(progress);
  }, [isMobile, scale, translateY, rotateX, rotateY, mouseX, mouseY, onHoverChange]);

  useEffect(() => {
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(updateScroll);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    updateScroll();
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, [updateScroll]);

  const panels: Record<TabId, React.ReactNode> = {
    dashboard: <DemoDashboard />,
    deals: <DemoCampaigns />,
    planner: <DemoPostPlanner />,
    calendar: <DemoCalendar />,
    inspiration: <DemoInspiration />,
    editing: <DemoEditing />,
    analytics: <DemoDashboard />,
    finances: <DemoFinances />,
  };

  // Mobile: simple static demo, no effects
  if (isMobile) {
    return (
      <div
        className="relative z-30 mt-8 w-full mx-auto"
        style={{ maxWidth: "600px" }}
      >
        <div className="relative z-30">
  {/* Browser chrome */}
  <div className="relative z-10 border border-[var(--hairline)] overflow-hidden bg-[var(--background)]">
    <div className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[var(--surface-secondary)] border-b border-[var(--hairline)]">
      <div className="flex gap-1">
        <span className="w-2 h-2 rounded-full bg-[var(--color-danger)]" />
        <span className="w-2 h-2 rounded-full bg-[var(--color-warning)]" />
        <span className="w-2 h-2 rounded-full bg-[var(--color-success)]" />
      </div>
      <div className="flex-1 mx-4">
        {/* i18n-exempt: domain name and product URL path */}
        <div className="bg-[var(--surface)] px-2 py-0.5 text-[9px] text-themed-dim text-center border border-[var(--hairline)] max-w-xs mx-auto">
          {/* i18n-exempt: domain name and product URL path */}
          rippleugc.com{TAB_PATHS[activeTab]}
        </div>
      </div>
    </div>
    <div className="flex h-[320px]">
      <div className="w-10 shrink-0 bg-[var(--surface)] border-e border-[var(--hairline)] flex flex-col py-2 px-1">
        <div className="px-1 mb-3 flex justify-center">
          <div className="w-5 h-5 bg-[var(--accent-fill)] flex items-center justify-center">
            <span className="text-white text-[8px] font-bold">R</span>
          </div>
        </div>
        <nav className="flex-1 space-y-0.5">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button key={tab.id} onClick={() => setActiveTab(tab.id)}
                className={`w-full flex items-center justify-center px-1.5 py-1.5 transition-colors ${isActive ? "bg-[var(--sel)] text-[var(--color-primary)]" : "text-themed-muted hover:bg-[var(--surface-hover)]"}`}>
                <Icon className={`h-3 w-3 shrink-0 ${isActive ? "text-[var(--color-primary)]" : "text-themed-dim"}`} />
              </button>
            );
          })}
        </nav>
      </div>
      <div className="flex-1 overflow-y-auto p-4 bg-[var(--background)] text-start">
        <AnimatePresence mode="wait">
          <motion.div key={activeTab} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.2, ease: "easeOut" }}>
            {panels[activeTab]}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative mt-8 md:mt-12 w-full" style={{ height: "280vh" }}>
      <div ref={stickyRef} className="sticky top-[12vh] z-30 w-full">
    {/* Reel wave effect behind the demo — full width */}
    <ReelWave progress={reelProgress} />
    <motion.div
      className="mx-auto px-6"
      style={{ width: "clamp(500px, 55vw, 950px)" }}
    >
    <motion.div
      className="relative z-30 w-full"
      style={{ perspective: 1200 }}
      initial={{ opacity: 0, y: 60 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.8, delay: 0.5, ease: [0.25, 0.4, 0.25, 1] }}
    >
      <motion.div
        ref={innerRef}
        style={{ rotateX, rotateY, scale, y: translateY, transformStyle: "preserve-3d", transformOrigin: "center center" }}
        className="relative z-30"
      >
      {/* Browser chrome */}
      <div className="relative z-10 md:border border-[var(--hairline)] overflow-hidden bg-[var(--background)]">
        {/* Title bar */}
        <div className="flex items-center gap-1.5 md:gap-2 px-2.5 md:px-4 py-1.5 md:py-2.5 bg-[var(--surface-secondary)] border-b border-[var(--hairline)]">
          <div className="flex gap-1 md:gap-1.5">
            <span className="w-2 h-2 md:w-3 md:h-3 rounded-full bg-[var(--color-danger)]" />
            <span className="w-2 h-2 md:w-3 md:h-3 rounded-full bg-[var(--color-warning)]" />
            <span className="w-2 h-2 md:w-3 md:h-3 rounded-full bg-[var(--color-success)]" />
          </div>
          <div className="flex-1 mx-4 md:mx-8">
            {/* i18n-exempt: domain name and product URL path */}
            <div className="bg-[var(--surface)] px-2 md:px-3 py-0.5 md:py-1 text-[9px] md:text-xs text-themed-dim text-center border border-[var(--hairline)] max-w-xs mx-auto">
              {/* i18n-exempt: domain name and product URL path */}
              rippleugc.com{TAB_PATHS[activeTab]}
            </div>
          </div>
        </div>

        {/* App layout: sidebar + content */}
        <div className="flex h-[45vw] min-h-[320px] max-h-[550px]">
          {/* Mini sidebar — icons only on mobile, full on md+ */}
          <div className="w-10 md:w-[140px] shrink-0 bg-[var(--surface)] border-e border-[var(--hairline)] flex flex-col py-2 md:py-3 px-1 md:px-2">
            {/* Logo */}
            <div className="px-1 md:px-2 mb-3 md:mb-4 flex justify-center md:justify-start">
              {/* Black lockup, no dark: swap — deliberate. This component has exactly
                  one consumer (app/page.tsx), and that page force-lights itself on
                  mount, so --surface here is always the Day value (#FFFFFF). A swap
                  would put the white lockup on white. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/logo-black.webp" alt={t("demo.chrome.logoAlt")} className="hidden md:block h-5" />
              <div className="md:hidden w-5 h-5 bg-[var(--accent-fill)] flex items-center justify-center">
                <span className="text-white text-[8px] font-bold">R</span>
              </div>
            </div>

            {/* Nav items */}
            <nav className="flex-1 space-y-0.5">
              {TABS.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={`w-full flex items-center justify-center md:justify-start gap-2 px-1.5 md:px-2 py-1.5 text-start transition-colors ${
 isActive
 ? "bg-[var(--sel)] text-[var(--color-primary)]"
 : "text-themed-muted hover:text-themed hover:bg-[var(--surface-hover)]"
 }`}
                  >
                    <Icon className={`h-3 w-3 shrink-0 ${isActive ? "text-[var(--color-primary)]" : "text-themed-dim"}`} />
                    <span className={`hidden md:inline text-[10px] ${isActive ? "font-semibold" : "font-medium"}`}>{t(tab.labelKey)}</span>
                  </button>
                );
              })}
            </nav>

            {/* Bottom user */}
            <div className="mt-auto border-t border-[var(--hairline)] pt-2 px-0.5 md:px-2 flex justify-center md:justify-start">
              <div className="flex items-center gap-1.5">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {/* i18n-exempt: demo persona name */}
                <img src="/profile-picture.webp" alt="Eason" width={20} height={20} className="w-5 h-5 rounded-full object-cover border border-[var(--hairline)] shrink-0" />
                <div className="hidden md:block min-w-0">
                  {/* i18n-exempt: demo persona name */}
                  <p className="text-[8px] font-medium text-themed truncate">Eason</p>
                  {/* i18n-exempt: product tier name */}
                  <p className="text-[7px] text-themed-dim truncate">Pro Plan</p>
                </div>
              </div>
            </div>
          </div>

          {/* Main content area */}
          <div className="flex-1 overflow-y-auto p-4 bg-[var(--background)] text-start">
            <AnimatePresence mode="wait">
              <motion.div
                key={activeTab}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.2, ease: "easeOut" }}
              >
                {panels[activeTab]}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </div>
      </motion.div>
    </motion.div>
    </motion.div>
      </div>
    </div>
  );
}
