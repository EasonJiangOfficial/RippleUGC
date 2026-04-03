"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useTheme } from "@/lib/theme-context";
import { CompetitorComparisonTable } from "@/components/CompetitorComparisonTable";
import { motion, AnimatePresence } from "framer-motion";
import {
  CalendarDays,
  LayoutGrid,
  CloudUpload,
  Layers,
  DollarSign,
  BarChart3,
  Sparkles,
  Clock,
  Zap,
  Rocket,
  Check,
  Play,
  Star,
  MessageSquare,
  ChevronDown,
  X,
  HardDrive,
  Bot,
} from "lucide-react";

/* ─── Animation helpers ─────────────────────────────────────────── */
const fadeUp = {
  hidden: { opacity: 0, y: 30 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.6, ease: [0.25, 0.4, 0.25, 1] as [number, number, number, number] } },
} as const;
const fadeIn = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: 0.5, ease: "easeOut" as const } },
};
const stagger = {
  visible: { transition: { staggerChildren: 0.12 } },
};

/* ─── Small feature card data ───────────────────────────────────── */
const smallFeatures = [
  {
    icon: LayoutGrid,
    title: "Visual Content Calendar",
    desc: "See your entire content schedule at a glance. Month, week, or day view — drag and drop to reschedule.",
    image: "/features/content-calendar.png",
    placeholder: "Visual content calendar with month view showing scheduled Instagram and TikTok posts",
  },
  {
    icon: Sparkles,
    title: "Video Inspiration Scraper",
    desc: "Scrape competitor accounts to see what's going viral. View counts, likes, engagement — find what works.",
    image: "/features/inspiration-scraper.png",
    placeholder: "Video inspiration scraper showing competitor TikTok and Instagram videos with view counts and engagement",
  },
  {
    icon: CloudUpload,
    title: "Cloud Video Library",
    desc: "Upload once, reuse forever. All your videos stored securely, ready to schedule to any account.",
    image: "/features/video-library.png",
    placeholder: "Cloud video library with uploaded UGC videos ready to schedule across social accounts",
  },
  {
    icon: Layers,
    title: "Batch Upload from Google Drive",
    desc: "Paste a Drive folder link, scan all videos, and schedule in bulk with auto-spaced times.",
    image: "/features/batch-upload.png",
    placeholder: "Batch upload videos from Google Drive with auto-spaced scheduling times",
  },
  {
    icon: MessageSquare,
    title: "Automatic Feedback via Discord",
    desc: "Get real-time post notifications and failure alerts sent directly to your Discord server. Stay in the loop without checking the dashboard.",
    image: "/features/discord-feedback.png",
    placeholder: "Discord bot notifications showing real-time post success and failure alerts",
  },
  {
    icon: Bot,
    title: "Auto Engagement Warmup Bot",
    desc: "Automatically scrolls your feed, likes posts, follows accounts, and leaves comments — all with human-like timing and anti-detection built in.",
    image: "/features/engagement-bot.png",
    placeholder: "Engagement warmup bot scrolling Instagram and TikTok feeds with automatic likes, follows, and comments",
  },
];

/* ─── Why section cards ─────────────────────────────────────────── */
const whyCards = [
  {
    icon: Clock,
    title: "Save hours every week",
    desc: "Stop logging into each app separately. Schedule all your posts from one dashboard and get your time back for creating.",
  },
  {
    icon: Zap,
    title: "Built for UGC, not generic social",
    desc: "Other tools are built for marketing teams posting graphics. RippleUGC is built for creators who post video content at scale across multiple accounts.",
  },
  {
    icon: LayoutGrid,
    title: "Real-time tracking, not static docs",
    desc: "No more tracking posts in Google Sheets. See live status of every post — scheduled, published, or failed — with automatic failure alerts.",
  },
  {
    icon: Rocket,
    title: "Start free in 60 seconds",
    desc: "No sales calls, no complex setup. Connect your accounts, upload a video, and schedule your first post — all in under a minute.",
  },
];

/* ─── Testimonials ──────────────────────────────────────────────── */
const testimonials = [
  {
    quote:
      "RippleUGC cut my posting time from 2 hours to 10 minutes. I manage 12 accounts and everything just runs on autopilot now.",
    name: "Alex Rivera",
    role: "UGC Creator, 12 accounts",
  },
  {
    quote:
      "The scheduling is dead simple. Upload, pick a time, done. I've tried Buffer and Later — nothing else is built for video-first creators like this.",
    name: "Priya Sharma",
    role: "Content Creator",
  },
  {
    quote:
      "I was posting manually to 8 TikTok accounts every day. Now I batch everything on Sunday and the whole week runs itself.",
    name: "Marcus Chen",
    role: "UGC Creator, 8 accounts",
  },
];

/* ─── Brand logos ──────────────────────────────────────────────── */
const brandLogos = [
  { src: "/slider/sideshift-logo.png", alt: "SideShift" },
  { src: "/slider/turbolearn-logo.png", alt: "Turbo AI" },
  { src: "/slider/polymarket-logo.png", alt: "Polymarket" },
  { src: "/slider/Manus-logo.png", alt: "Manus" },
  { src: "/slider/Kalshi-logo.png", alt: "Kalshi" },
  { src: "/slider/jobright-logo .png", alt: "Jobright" },
  { src: "/slider/ape-logo.png", alt: "Ape" },
  { src: "/slider/bloom-logo.png", alt: "Bloom" },
  { src: "/slider/methods-logo.png", alt: "Methods" },
];

/* ─── Image placeholder ─────────────────────────────────────────── */
function ImgPlaceholder({ label, className = "", dark = false }: { label: string; className?: string; dark?: boolean }) {
  return (
    <div
      className={`flex items-center justify-center text-sm font-medium ${
        dark
          ? "bg-slate-800/50 text-slate-400"
          : "bg-gray-100 border border-gray-200 text-gray-400"
      } ${className}`}
    >
      {label}
    </div>
  );
}

/* ─── Feature image with fallback ───────────────────────────────── */
function FeatureImg({
  src,
  placeholder,
  className = "",
  dark = false,
}: {
  src: string;
  placeholder: string;
  className?: string;
  dark?: boolean;
}) {
  const [err, setErr] = useState(false);
  if (err) return <ImgPlaceholder label={placeholder} className={className} dark={dark} />;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={placeholder}
      className={className}
      onError={() => setErr(true)}
    />
  );
}

/* ════════════════════════════════════════════════════════════════════
   LANDING PAGE
   ════════════════════════════════════════════════════════════════════ */
export default function LandingPage() {
  const { setTheme } = useTheme();
  const [yearly, setYearly] = useState(true);
  const [breakdownOpen, setBreakdownOpen] = useState(false);
  const [showContact, setShowContact] = useState(false);
  const [contactForm, setContactForm] = useState({ name: "", email: "", company: "", message: "" });
  const [contactStatus, setContactStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");

  // Force light mode on landing page
  useEffect(() => {
    const previous = localStorage.getItem("theme") as "dark" | "light" | null;
    setTheme("light");
    return () => {
      if (previous && previous !== "light") setTheme(previous);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "RippleUGC",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    url: "https://rippleugc.com",
    description:
      "Schedule videos, auto-post to Instagram Reels & TikTok, track views & earnings, and manage campaigns — all from one dashboard.",
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
      description: "Free trial available. Pro starts at $20/month.",
    },
    aggregateRating: {
      "@type": "AggregateRating",
      ratingValue: "4.9",
      ratingCount: "120",
    },
  };

  return (
    <div className="min-h-screen text-gray-900 bg-white">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      {/* ── SECTION 1: Nav ─────────────────────────────────────────── */}
      <nav className="fixed top-0 inset-x-0 z-50 flex items-center justify-between px-6 bg-white/80 backdrop-blur-xl border-b border-gray-200 h-16">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/Full-black-transparent.png" alt="RippleUGC logo" className="h-10" />

        <div className="hidden md:flex items-center gap-8 text-sm text-gray-500 absolute left-1/2 -translate-x-1/2">
          <a href="#features" className="hover:text-gray-900 transition-colors">
            Features
          </a>
          <a href="#how-it-works" className="hover:text-gray-900 transition-colors">
            How It Works
          </a>
          <a href="#pricing" className="hover:text-gray-900 transition-colors">
            Pricing
          </a>
          {/* FOR BRANDS — future iteration
          <a href="#brands" className="hover:text-gray-900 transition-colors">
            For Brands
          </a>
          */}
        </div>

        <div className="flex items-center gap-3">
          <Link href="/login" className="px-4 py-2 text-sm text-gray-500 hover:text-gray-900 transition-colors">
            Sign In
          </Link>
          <Link
            href="/register"
            className="px-5 py-2 text-sm font-semibold text-white rounded-full hover:opacity-90 transition-opacity"
            style={{ backgroundColor: "#2563eb" }}
          >
            Get Started
          </Link>
        </div>
      </nav>

      {/* ── SECTION 2: Hero (Motion-style gradient rectangle) ──────── */}
      <section className="relative pt-36 pb-10 px-6 overflow-hidden">
        {/* Light gradient U-shape — behind content, extends to ~50% behind hero image */}
        <div className="absolute inset-0 pointer-events-none overflow-hidden" style={{ zIndex: 0 }}>
          <div
            className="absolute -top-4 left-1/2 -translate-x-1/2 w-[1648px] h-[82%] rounded-b-[2.5rem]"
            style={{
              background: "linear-gradient(180deg, #dbeafe 0%, #bfdbfe 30%, #93c5fd 60%, #bfdbfe 100%)",
              maskImage: "linear-gradient(to bottom, transparent 0%, transparent 8%, black 30%, black 100%)",
              WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, transparent 8%, black 30%, black 100%)",
            }}
          />
        </div>

        <div className="relative z-10 flex flex-col items-center text-center max-w-5xl mx-auto">
          <motion.div
            initial="hidden"
            whileInView="visible"
            viewport={{ once: true }}
            variants={fadeUp}
            className="inline-flex items-center gap-2 bg-blue-50 border border-blue-200 px-4 py-1.5 rounded-full text-sm text-blue-600 mb-8"
          >
            <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
            Now scheduling to Instagram &amp; TikTok
          </motion.div>

          <motion.h1
            initial="hidden"
            whileInView="visible"
            viewport={{ once: true }}
            variants={fadeUp}
            className="text-5xl md:text-7xl font-extrabold tracking-tight max-w-4xl leading-[1.08] text-gray-900"
          >
            Automate your UGC
            <br />
            <span className="text-blue-600">content workflow.</span>
          </motion.h1>

          <motion.p
            initial="hidden"
            whileInView="visible"
            viewport={{ once: true }}
            variants={fadeUp}
            className="mt-6 text-lg md:text-xl text-gray-500 max-w-2xl leading-relaxed"
          >
            Schedule videos to Instagram and TikTok across all your accounts. Upload once, set your
            time, and let RippleUGC handle the rest — even while you sleep.
          </motion.p>

          <motion.div initial="hidden" whileInView="visible" viewport={{ once: true }} variants={fadeUp}>
            <Link
              href="/register"
              className="mt-10 inline-block px-8 py-4 text-base font-semibold text-white bg-blue-600 rounded-xl shadow-lg shadow-blue-600/25 hover:bg-blue-500 hover:shadow-xl hover:shadow-blue-600/30 hover:scale-[1.02] transition-all"
            >
              Start your free trial
            </Link>
          </motion.div>

          {/* Hero image — sits over the gradient rectangle */}
          <motion.div
            initial="hidden"
            whileInView="visible"
            viewport={{ once: true }}
            variants={fadeUp}
            className="mt-20 w-full"
          >
            <FeatureImg
              src="/hero-dashboard.png"
              placeholder="RippleUGC dashboard showing scheduled posts, view analytics, and earnings tracking for UGC creators"
              className="w-full rounded-2xl shadow-2xl shadow-gray-300/50 border border-gray-200"
            />
          </motion.div>
        </div>
      </section>

      {/* ── SECTION 3: Logo Bar (Auto-Scrolling) ──────────────────── */}
      <section className="py-12 bg-white">
        <motion.p
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={fadeIn}
          className="text-center text-sm text-gray-400 uppercase tracking-widest font-medium mb-8"
        >
          Used by creators from these brands
        </motion.p>
        <div className="overflow-hidden logo-fade">
          <div className="flex animate-scroll w-max items-center">
            {[...brandLogos, ...brandLogos].map((logo, i) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={i}
                src={logo.src}
                alt={logo.alt}
                className="mx-10 h-8 w-auto object-contain shrink-0 grayscale opacity-50 hover:grayscale-0 hover:opacity-100 transition-all duration-300"
              />
            ))}
          </div>
        </div>
      </section>

      {/* ════════════════════════════════════════════════════════════════
          SOLO FEATURE SECTIONS
          ════════════════════════════════════════════════════════════════ */}

      {/* ── SOLO 1: Scheduling ─────────────────────────────────────── */}
      <section id="features" className="py-24">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-6xl mx-auto px-6 grid grid-cols-1 lg:grid-cols-2 gap-16 items-center"
        >
          <motion.div variants={fadeUp}>
            <div className="inline-flex items-center gap-2 bg-blue-50 border border-blue-200 px-3 py-1 rounded-full text-xs text-blue-600 uppercase tracking-widest mb-4">
              SCHEDULING
            </div>
            <h2 className="text-3xl md:text-5xl font-bold text-gray-900 mb-6">
              Schedule once, publish everywhere
            </h2>
            <p className="text-gray-500 text-lg leading-relaxed mb-8">
              Connect all your Instagram and TikTok accounts. Pick your video, write your caption,
              choose the time — RippleUGC posts it automatically across every account you select. Drag
              and drop in the calendar to reschedule instantly.
            </p>
            <ul className="space-y-3">
              {[
                "Post to multiple accounts simultaneously",
                "Visual calendar with month, week, and day views",
                "Drag and drop to reschedule posts",
                "Automatic retry on temporary failures",
              ].map((b) => (
                <li key={b} className="flex items-start gap-3 text-gray-600">
                  <Check className="w-5 h-5 text-blue-600 mt-0.5 shrink-0" />
                  {b}
                </li>
              ))}
            </ul>
          </motion.div>
          <motion.div variants={fadeUp}>
            <FeatureImg
              src="/features/schedule-form.png"
              placeholder="Schedule posts to Instagram and TikTok with caption, hashtags, and multi-account selection"
              className="w-full rounded-2xl"
            />
          </motion.div>
        </motion.div>
      </section>

      {/* ── SOLO 2: Earnings ──────────────────────────────────────── */}
      <section className="py-24 bg-gray-50">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-6xl mx-auto px-6"
        >
          <motion.div variants={fadeUp} className="text-center mb-12">
            <div className="inline-flex items-center gap-2 bg-blue-50 border border-blue-200 px-3 py-1 rounded-full text-xs text-blue-600 uppercase tracking-widest mb-4">
              EARNINGS
            </div>
            <h2 className="text-3xl md:text-5xl font-bold text-gray-900 mb-6">
              Track every dollar you earn
            </h2>
            <p className="text-gray-500 text-lg leading-relaxed max-w-2xl mx-auto">
              See exactly how much you&apos;ve made — per video, per campaign, per month. RippleUGC
              automatically calculates base pay plus view-based bonuses, so you always know what
              you&apos;re owed.
            </p>
          </motion.div>
          <motion.div variants={fadeUp}>
            <FeatureImg
              src="/features/earnings-detail.png"
              placeholder="UGC creator earnings dashboard with per-video base pay and view bonus tracking"
              className="w-full rounded-2xl"
            />
          </motion.div>
          <motion.div variants={fadeUp} className="flex justify-center gap-8 mt-10">
            {[
              "Base pay + view bonus tracking per video",
              "Filter by campaign, time period, or platform",
              "Export your earnings to CSV anytime",
            ].map((b) => (
              <div key={b} className="flex items-center gap-2 text-gray-600">
                <Check className="w-5 h-5 text-blue-600 shrink-0" />
                <span className="text-sm">{b}</span>
              </div>
            ))}
          </motion.div>
        </motion.div>
      </section>

      {/* ── SOLO 3: Live Dashboard ─────────────────────────────────── */}
      <section className="py-24">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-6xl mx-auto px-6 grid grid-cols-1 lg:grid-cols-2 gap-16 items-center"
        >
          <motion.div variants={fadeUp}>
            <div className="inline-flex items-center gap-2 bg-blue-50 border border-blue-200 px-3 py-1 rounded-full text-xs text-blue-600 uppercase tracking-widest mb-4">
              DASHBOARD
            </div>
            <h2 className="text-3xl md:text-5xl font-bold text-gray-900 mb-6">
              Your command center at a glance
            </h2>
            <p className="text-gray-500 text-lg leading-relaxed mb-8">
              See exactly how many posts are scheduled, how many went live today, and flag any failures
              — all from one dashboard. Real-time stats, recent activity, and actionable insights
              without digging through menus.
            </p>
            <ul className="space-y-3">
              {[
                "Scheduled, published, and failed post counts",
                "Recent post activity with live status",
                "Instant failure alerts so nothing slips through",
              ].map((b) => (
                <li key={b} className="flex items-start gap-3 text-gray-600">
                  <Check className="w-5 h-5 text-blue-600 mt-0.5 shrink-0" />
                  {b}
                </li>
              ))}
            </ul>
          </motion.div>
          <motion.div variants={fadeUp}>
            <FeatureImg
              src="/features/dashboard-stats.png"
              placeholder="Real-time dashboard with scheduled, published, and failed post counts and recent activity feed"
              className="w-full rounded-2xl shadow-xl shadow-gray-200/50 border border-gray-100"
            />
          </motion.div>
        </motion.div>
      </section>

      {/* ── SOLO 4: Google Drive Auto-Schedule ─────────────────────── */}
      <section className="py-24 bg-gray-50">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-6xl mx-auto px-6 grid grid-cols-1 lg:grid-cols-2 gap-16 items-center"
        >
          <motion.div variants={fadeUp} className="order-2 lg:order-1">
            <div className="relative aspect-square max-w-md mx-auto">
              <div className="absolute inset-0 bg-gradient-to-br from-blue-100 to-blue-50 rounded-3xl" />
              <div className="absolute inset-6 bg-white rounded-2xl shadow-lg border border-gray-100 p-6 flex flex-col justify-center">
                <div className="flex items-center gap-3 mb-6">
                  <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center">
                    <HardDrive className="w-5 h-5 text-blue-600" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-gray-900">Google Drive</p>
                    <p className="text-xs text-gray-400">Connected</p>
                  </div>
                  <div className="ml-auto w-2 h-2 rounded-full bg-emerald-400" />
                </div>
                <div className="space-y-3">
                  {["Morning_Routine.mp4", "GRWM_Date_Night.mp4", "Product_Review.mp4"].map((name, i) => (
                    <div key={name} className="flex items-center gap-3 p-3 rounded-xl bg-gray-50 border border-gray-100">
                      <div className="w-8 h-8 rounded-lg bg-blue-100 flex items-center justify-center text-xs font-bold text-blue-600">{i + 1}</div>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium text-gray-900 truncate">{name}</p>
                        <p className="text-[10px] text-gray-400">{["9:00 AM", "12:00 PM", "6:00 PM"][i]} — Auto-scheduled</p>
                      </div>
                      <Check className="w-4 h-4 text-emerald-500" />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </motion.div>
          <motion.div variants={fadeUp} className="order-1 lg:order-2">
            <div className="inline-flex items-center gap-2 bg-blue-50 border border-blue-200 px-3 py-1 rounded-full text-xs text-blue-600 uppercase tracking-widest mb-4">
              AUTO-SCHEDULE
            </div>
            <h2 className="text-3xl md:text-5xl font-bold text-gray-900 mb-6">
              Drop videos in Drive, we handle the rest
            </h2>
            <p className="text-gray-500 text-lg leading-relaxed mb-8">
              Connect a Google Drive folder to any campaign. Every time you add a new video,
              RippleUGC automatically detects it, uploads it, and schedules it across your accounts
              — with smart time spacing based on your daily posting target.
            </p>
            <ul className="space-y-3">
              {[
                "Auto-detects new videos every 2 minutes",
                "Smart scheduling based on your daily post target",
                "Uses filename as caption + campaign default hashtags",
                "Optional feedback routing via Discord or Slack",
                "Supports personal and shared Google Drive folders",
              ].map((b) => (
                <li key={b} className="flex items-start gap-3 text-gray-600">
                  <Check className="w-5 h-5 text-blue-600 mt-0.5 shrink-0" />
                  {b}
                </li>
              ))}
            </ul>
          </motion.div>
        </motion.div>
      </section>

      {/* ════════════════════════════════════════════════════════════════
          SMALL FEATURES CARD GRID
          ════════════════════════════════════════════════════════════════ */}
      <section id="how-it-works" className="py-24 bg-gray-50">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-6xl mx-auto px-6"
        >
          <motion.div variants={fadeUp} className="text-center mb-16">
            <div className="inline-flex items-center gap-2 bg-blue-50 border border-blue-200 px-3 py-1 rounded-full text-xs text-blue-600 uppercase tracking-widest mb-4">
              AND MORE
            </div>
            <h2 className="text-3xl md:text-5xl font-bold text-gray-900 max-w-3xl mx-auto">
              Everything else you need
            </h2>
            <p className="mt-4 text-lg text-gray-500 max-w-2xl mx-auto">
              Powerful tools that round out your content workflow.
            </p>
          </motion.div>

          <motion.div variants={stagger} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {smallFeatures.map((f) => (
              <motion.div
                key={f.title}
                variants={fadeUp}
                className="bg-white border border-gray-200 rounded-2xl overflow-hidden hover:shadow-lg hover:shadow-gray-100 transition-all duration-300 flex flex-col"
              >
                <div className="p-6 flex-shrink-0">
                  <div className="w-12 h-12 rounded-xl bg-blue-50 flex items-center justify-center mb-4">
                    <f.icon className="w-6 h-6 text-blue-600" />
                  </div>
                  <h3 className="text-lg font-semibold text-gray-900 mb-2">{f.title}</h3>
                  <p className="text-gray-500 text-sm leading-relaxed">{f.desc}</p>
                </div>
                <div className="flex-1 px-4 pb-4">
                  <FeatureImg
                    src={f.image}
                    placeholder={f.placeholder}
                    className="w-full rounded-xl border border-gray-100"
                  />
                </div>
              </motion.div>
            ))}
          </motion.div>
        </motion.div>
      </section>

      {/* ── BRAND FEATURES — COMMENTED OUT ─────────────────────────
      <section id="brands" className="max-w-6xl mx-auto px-6 py-24">
        <div className="text-center mb-16">
          <div className="inline-flex items-center gap-2 bg-blue-50 border border-blue-200 px-3 py-1 rounded-full text-xs text-blue-600 uppercase tracking-widest mb-4">
            FOR BRANDS
          </div>
          <h2 className="text-3xl md:text-5xl font-bold text-gray-900 max-w-3xl mx-auto">
            Built for brands that scale UGC
          </h2>
          <p className="mt-4 text-lg text-gray-500 max-w-2xl mx-auto">
            Track every creator, every video, every view. Automate payments and streamline your UGC pipeline.
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          <div className="bg-white border border-gray-200 rounded-2xl p-6">
            <h3 className="font-semibold text-lg text-gray-900 mb-2">Creator Management</h3>
            <p className="text-gray-500 text-sm">Invite and manage creators across campaigns. Track each creator's videos, views, and performance.</p>
          </div>
          <div className="bg-white border border-gray-200 rounded-2xl p-6">
            <h3 className="font-semibold text-lg text-gray-900 mb-2">Campaign Tracking</h3>
            <p className="text-gray-500 text-sm">Monitor content delivery and performance in real time.</p>
          </div>
          <div className="bg-white border border-gray-200 rounded-2xl p-6">
            <h3 className="font-semibold text-lg text-gray-900 mb-2">Automated Payments</h3>
            <p className="text-gray-500 text-sm">Set base pay per video + view tier bonuses. Pay creators via PayPal, Wise, or wire.</p>
          </div>
        </div>
      </section>
      ── END BRAND FEATURES ──────────────────────────────────────── */}

      {/* ── Video Demo — HIDDEN FOR NOW ──────────────────────────
      <section className="py-24">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-5xl mx-auto px-6 text-center"
        >
          <motion.h2 variants={fadeUp} className="text-3xl md:text-5xl font-bold text-gray-900 mb-4">
            See RippleUGC in action
          </motion.h2>
          <motion.p variants={fadeUp} className="text-lg text-gray-500 max-w-xl mx-auto mb-12">
            Watch how creators schedule a week of content in under 2 minutes.
          </motion.p>
          <motion.div
            variants={fadeUp}
            className="relative aspect-video bg-gray-900 rounded-2xl shadow-2xl overflow-hidden flex items-center justify-center cursor-pointer group"
          >
            <div className="w-20 h-20 rounded-full bg-white/90 flex items-center justify-center group-hover:scale-110 transition-transform">
              <Play className="w-8 h-8 text-blue-600 ml-1" fill="currentColor" />
            </div>
            <div className="absolute inset-0 bg-gradient-to-t from-black/20 to-transparent pointer-events-none" />
          </motion.div>
        </motion.div>
      </section>
      ── END Video Demo ─────────────────────────────────────── */}

      {/* ── Dark Section — Why RippleUGC — HIDDEN FOR NOW ─────────
      <section className="py-24" style={{ backgroundColor: "#0f1d3d" }}>
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-6xl mx-auto px-6"
        >
          <motion.h2 variants={fadeUp} className="text-3xl md:text-5xl font-bold text-white text-center mb-4">
            Why creators choose RippleUGC
          </motion.h2>
          <motion.p variants={fadeUp} className="text-lg text-blue-200/70 text-center max-w-xl mx-auto mb-16">
            Purpose-built for UGC creators who need to move fast.
          </motion.p>

          <motion.div variants={stagger} className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {whyCards.map((card) => (
              <motion.div
                key={card.title}
                variants={fadeUp}
                className="bg-white/5 backdrop-blur border border-white/10 rounded-2xl p-8 hover:bg-white/10 transition-colors"
              >
                <div className="w-12 h-12 rounded-xl bg-white/10 flex items-center justify-center mb-4">
                  <card.icon className="w-6 h-6 text-white" />
                </div>
                <h3 className="text-xl font-semibold text-white mb-2">{card.title}</h3>
                <p className="text-blue-100/70 text-sm leading-relaxed">{card.desc}</p>
              </motion.div>
            ))}
          </motion.div>
        </motion.div>
      </section>
      ── END Why RippleUGC ─── */}

      {/* ── Stats Callout — HIDDEN FOR NOW ─────────────────────────
      <section className="py-24">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-4xl mx-auto px-6 flex flex-col md:flex-row items-center justify-center gap-12 md:gap-0 md:divide-x divide-gray-200"
        >
          {[
            { number: "10,000+", label: "creators on the platform" },
            { number: "50,000+", label: "posts scheduled and counting" },
            { number: "99.9%", label: "uptime reliability" },
          ].map((stat) => (
            <motion.div key={stat.label} variants={fadeUp} className="text-center px-12">
              <p className="text-5xl md:text-6xl font-extrabold text-gray-900">{stat.number}</p>
              <p className="mt-2 text-gray-500">{stat.label}</p>
            </motion.div>
          ))}
        </motion.div>
      </section>
      ── END Stats Callout ──────────────────────────────────────── */}

      {/* ── Testimonials — HIDDEN FOR NOW ──────────────────────────
      <section className="py-24 bg-gray-50">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-6xl mx-auto px-6"
        >
          <motion.h2 variants={fadeUp} className="text-3xl md:text-5xl font-bold text-gray-900 text-center mb-4">
            Loved by creators
          </motion.h2>
          <motion.p variants={fadeUp} className="text-lg text-gray-500 text-center mb-16">
            Here&apos;s what our community has to say.
          </motion.p>

          <motion.div variants={stagger} className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {testimonials.map((t) => (
              <motion.div
                key={t.name}
                variants={fadeUp}
                className="bg-white border border-gray-200 rounded-2xl p-8 flex flex-col"
              >
                <div className="flex gap-1 mb-4">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <Star key={i} className="w-4 h-4 text-yellow-400" fill="currentColor" />
                  ))}
                </div>
                <p className="text-gray-700 leading-relaxed italic flex-1">
                  &ldquo;{t.quote}&rdquo;
                </p>
                <div className="border-t border-gray-100 mt-6 pt-4 flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-gray-200 flex items-center justify-center text-gray-500 text-sm font-bold">
                    {t.name.charAt(0)}
                  </div>
                  <div>
                    <p className="font-semibold text-gray-900 text-sm">{t.name}</p>
                    <p className="text-gray-500 text-xs">{t.role}</p>
                  </div>
                </div>
              </motion.div>
            ))}
          </motion.div>
        </motion.div>
      </section>
      ── END Testimonials ─────────────────────────────────────── */}

      {/* ── Pricing ────────────────────────────────────────────────── */}
      <section id="pricing" className="max-w-5xl mx-auto px-6 py-24">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="text-center"
        >
          <motion.div variants={fadeUp} className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-600 text-xs font-semibold mb-4">
            <Sparkles className="w-3 h-3" />
            7-day free trial included
          </motion.div>
          <motion.h2 variants={fadeUp} className="text-3xl md:text-5xl font-bold text-gray-900 mb-3">
            Simple, transparent pricing
          </motion.h2>
          <motion.p variants={fadeUp} className="text-lg text-gray-500 mb-6">
            Start with a 7-day free trial. Cancel anytime.
          </motion.p>
        </motion.div>

        {/* Billing toggle */}
        <div className="flex items-center justify-center gap-3 mb-14">
          <span className={`text-sm font-medium ${!yearly ? "text-gray-900" : "text-gray-400"}`}>
            Monthly
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={yearly}
            onClick={() => setYearly(!yearly)}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors duration-200 ${
              yearly ? "bg-blue-600" : "bg-gray-300"
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow ring-0 transition-transform duration-200 mt-0.5 ${
                yearly ? "translate-x-[22px]" : "translate-x-0.5"
              }`}
            />
          </button>
          <span className={`text-sm font-medium ${yearly ? "text-gray-900" : "text-gray-400"}`}>
            Yearly
            <span className="ml-1.5 text-xs text-green-600 font-semibold">Save 33%</span>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 max-w-3xl mx-auto">
          {/* Free Plan card (after trial expires) */}
          <motion.div
            initial="hidden"
            whileInView="visible"
            viewport={{ once: true }}
            variants={fadeUp}
            className="relative border border-gray-200 rounded-2xl p-8 flex flex-col gap-5 bg-white"
          >
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-gray-500 mb-2">
                Free Plan
              </p>
              <div className="flex items-end gap-1">
                <span className="text-5xl font-extrabold text-gray-900">$0</span>
                <span className="text-gray-400 mb-1.5 text-sm">/forever</span>
              </div>
              <p className="text-sm text-gray-400 mt-1">After your 7-day trial ends</p>
            </div>

            <ul className="flex flex-col gap-2.5 text-sm text-gray-500 flex-1">
              {[
                "5 video uploads per day",
                "1 campaign",
                "3 view refreshes per day",
                "Manual upload only",
              ].map((item) => (
                <li key={item} className="flex items-center gap-2.5">
                  <Check className="w-4 h-4 text-gray-400 shrink-0" />
                  {item}
                </li>
              ))}
            </ul>

            <div className="border-t border-gray-100 pt-3">
              <p className="text-xs font-medium text-gray-400 mb-2">Not included:</p>
              <ul className="flex flex-col gap-1.5 text-xs text-gray-400">
                {[
                  "Google Drive batch upload",
                  "Post planner templates",
                  "Video inspiration scraper",
                  "Engagement scroll bot",
                  "Auto-feedback (Discord/Slack)",
                ].map((item) => (
                  <li key={item} className="flex items-center gap-2">
                    <X className="w-3 h-3 text-gray-300 shrink-0" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>

          </motion.div>

          {/* Creator Pro plan */}
          <motion.div
            initial="hidden"
            whileInView="visible"
            viewport={{ once: true }}
            variants={fadeUp}
            className="relative border border-blue-200 rounded-2xl p-8 flex flex-col gap-5"
            style={{ background: "linear-gradient(to bottom, #eff6ff, #ffffff)" }}
          >
            <div
              className="absolute -top-3.5 left-1/2 -translate-x-1/2 text-white text-xs font-bold px-4 py-1.5 rounded-full whitespace-nowrap inline-flex items-center gap-1.5"
              style={{ backgroundColor: "#2563eb" }}
            >
              <Sparkles className="w-3 h-3" />
              MOST POPULAR
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-blue-600 mb-2">
                Creator Pro
              </p>
              <div className="flex items-end gap-1">
                <span className="text-5xl font-extrabold text-gray-900">
                  {yearly ? "$20" : "$30"}
                </span>
                <span className="text-gray-400 mb-1.5 text-sm">/month</span>
              </div>
              {yearly && (
                <p className="text-sm text-green-600 mt-1">$240/year — save $120</p>
              )}
              {!yearly && <p className="text-sm text-gray-400 mt-1">Billed monthly</p>}
            </div>

            {/* Collapsible value breakdown */}
            <button
              type="button"
              onClick={() => setBreakdownOpen((o) => !o)}
              className="w-full flex items-center justify-between rounded-xl bg-blue-50 border border-blue-100 px-4 py-3 text-sm font-semibold text-gray-800 hover:bg-blue-100/60 transition-colors"
            >
              <span>See how 1 UGC video pays for itself</span>
              <motion.span
                animate={{ rotate: breakdownOpen ? 180 : 0 }}
                transition={{ duration: 0.2 }}
              >
                <ChevronDown className="w-4 h-4 text-gray-400" />
              </motion.span>
            </button>
            <AnimatePresence initial={false}>
              {breakdownOpen && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.25, ease: "easeInOut" }}
                  className="overflow-hidden -mt-3"
                >
                  <div className="rounded-xl bg-blue-50 border border-blue-100 p-4 text-sm">
                    <p className="font-semibold text-gray-800 mb-2">
                      1 UGC video covers the cost:
                    </p>
                    <div className="flex flex-col gap-1.5 text-gray-600 text-xs leading-relaxed">
                      <p>
                        At $25 base pay per video,{" "}
                        <span className="font-semibold text-gray-800">
                          just 1 video pays for your entire month
                        </span>
                        .
                      </p>
                      <p>
                        Manual posting takes ~20 min per video. At 3 videos/day, that&apos;s{" "}
                        <span className="font-semibold text-gray-800">30 hours/month</span> just
                        uploading.
                      </p>
                      <p>
                        RippleUGC cuts that to minutes. Use those{" "}
                        <span className="font-semibold text-gray-800">25+ extra hours to create 75 more videos</span> — worth{" "}
                        <span className="font-semibold text-emerald-600">$1,875/month</span> at $25
                        each.
                      </p>
                    </div>
                    <p className="text-[11px] text-blue-400 mt-2">
                      Based on 3 videos/day, 20 min manual posting time, $25/video base pay.
                    </p>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <ul className="flex flex-col gap-2.5 text-sm text-gray-500 flex-1">
              {[
                "30 video uploads per day",
                "5 campaigns",
                "10 view refreshes per day",
                "Google Drive batch upload",
                "Post planner templates",
                "Video inspiration scraper",
                "Engagement scroll bot",
                "Auto-feedback (Discord/Slack)",
                "Priority support",
              ].map((item) => (
                <li key={item} className="flex items-center gap-2.5">
                  <Check className="w-4 h-4 text-blue-500 shrink-0" />
                  {item}
                </li>
              ))}
            </ul>

            <Link
              href="/register"
              className="text-center py-3 rounded-xl text-sm font-semibold text-white hover:opacity-90 transition-opacity"
              style={{ backgroundColor: "#2563eb" }}
            >
              Start free trial
            </Link>
            <p className="text-center text-xs text-gray-400">No credit card required. Cancel anytime.</p>
          </motion.div>

          {/* ── Brand pricing card — COMMENTED OUT ──────────────────
          <div className="relative border border-blue-200 rounded-2xl p-8 flex flex-col gap-5" style={{ background: "linear-gradient(to bottom, #eff6ff, #ffffff)" }}>
            <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 text-white text-xs font-bold px-4 py-1.5 rounded-full whitespace-nowrap" style={{ backgroundColor: "#2563eb" }}>
              FOR BRANDS
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-blue-600 mb-2">Brand</p>
              <div className="flex items-end gap-1">
                <span className="text-4xl font-extrabold text-gray-900">Contact Sales</span>
              </div>
              <p className="text-sm text-gray-400 mt-1">Custom pricing for your team</p>
            </div>
            <ul className="flex flex-col gap-2.5 text-sm text-gray-500 flex-1">
              {["Everything in Creator Pro", "Creator management dashboard", "Campaign analytics & reporting", "Automated creator payments", "Video inspiration scraper", "Invite unlimited creators", "Custom payment structures", "Dedicated support"].map((item) => (
                <li key={item} className="flex items-center gap-2.5">
                  <Check className="w-4 h-4 text-blue-500 shrink-0" />
                  {item}
                </li>
              ))}
            </ul>
            <button
              onClick={() => setShowContact(true)}
              className="text-center py-3 rounded-xl text-sm font-semibold text-white hover:opacity-90 transition-opacity cursor-pointer"
              style={{ backgroundColor: "#2563eb" }}
            >
              Talk to Sales
            </button>
          </div>
          ── END BRAND PRICING ──────────────────────────────────── */}
        </div>
      </section>

      {/* ── Competitor Comparison ──────────────────────────────────── */}
      <section className="max-w-5xl mx-auto px-6 pb-20">
        <CompetitorComparisonTable variant="light" />
      </section>

      {/* ── Final CTA ──────────────────────────────────────────────── */}
      <section className="py-24 bg-gradient-to-b from-blue-50 to-white">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-3xl mx-auto px-6 text-center"
        >
          <motion.h2 variants={fadeUp} className="text-3xl md:text-5xl font-bold text-gray-900 mb-4">
            Ready to stop posting manually?
          </motion.h2>
          <motion.p variants={fadeUp} className="text-lg text-gray-500 max-w-lg mx-auto mb-10">
            Join thousands of creators automating their UGC content pipeline with RippleUGC.
          </motion.p>
          <motion.div variants={fadeUp}>
            <Link
              href="/register"
              className="inline-block px-10 py-4 text-lg font-semibold rounded-xl text-white shadow-lg shadow-blue-200 hover:opacity-90 transition-opacity"
              style={{ backgroundColor: "#2563eb" }}
            >
              Get started free
            </Link>
          </motion.div>
          <motion.p variants={fadeIn} className="mt-4 text-sm text-gray-400">
            7-day free trial &middot; No credit card required &middot; Cancel anytime
          </motion.p>
        </motion.div>
      </section>

      {/* ── Footer ─────────────────────────────────────────────────── */}
      <footer className="border-t border-gray-200 py-16">
        <div className="max-w-6xl mx-auto px-6">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-12">
            <div className="col-span-2 md:col-span-1">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/Full-black-transparent.png" alt="RippleUGC logo" className="h-8 mb-4" />
              <p className="text-sm text-gray-400 max-w-xs">
                Automate your UGC content workflow.
              </p>
            </div>
            <div>
              <h4 className="text-sm font-semibold text-gray-900 uppercase tracking-wider mb-4">
                Product
              </h4>
              <ul className="space-y-2 text-sm text-gray-500">
                <li><a href="#features" className="hover:text-gray-900 transition-colors">Features</a></li>
                <li><a href="#pricing" className="hover:text-gray-900 transition-colors">Pricing</a></li>
                <li><a href="#how-it-works" className="hover:text-gray-900 transition-colors">How It Works</a></li>
              </ul>
            </div>
            <div>
              <h4 className="text-sm font-semibold text-gray-900 uppercase tracking-wider mb-4">
                Company
              </h4>
              <ul className="space-y-2 text-sm text-gray-500">
                {/* COMING SOON */}
                {/* <li><a href="/about" className="hover:text-gray-900 transition-colors">About</a></li> */}
                {/* <li><a href="/blog" className="hover:text-gray-900 transition-colors">Blog</a></li> */}
                <li>
                  <button onClick={() => setShowContact(true)} className="hover:text-gray-900 transition-colors cursor-pointer">
                    Contact
                  </button>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="text-sm font-semibold text-gray-900 uppercase tracking-wider mb-4">
                Legal
              </h4>
              <ul className="space-y-2 text-sm text-gray-500">
                <li><a href="/privacy" className="hover:text-gray-900 transition-colors">Privacy Policy</a></li>
                <li><a href="/terms" className="hover:text-gray-900 transition-colors">Terms of Service</a></li>
              </ul>
            </div>
          </div>
          <div className="border-t border-gray-100 mt-12 pt-8 text-center">
            <p className="text-sm text-gray-400">
              &copy; {new Date().getFullYear()} RippleUGC. All rights reserved.
            </p>
          </div>
        </div>
      </footer>

      {/* ── Contact Sales Modal ────────────────────────────────────── */}
      {showContact && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 backdrop-blur-sm"
          onClick={() => { setShowContact(false); setContactStatus("idle"); }}
        >
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md mx-4 p-8" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-xl font-bold text-gray-900">Talk to Sales</h3>
              <button onClick={() => { setShowContact(false); setContactStatus("idle"); }} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">&times;</button>
            </div>

            {contactStatus === "sent" ? (
              <div className="text-center py-8">
                <div className="text-4xl mb-4">&#10003;</div>
                <p className="text-lg font-semibold text-gray-900 mb-2">Message sent!</p>
                <p className="text-sm text-gray-500">We&apos;ll get back to you shortly.</p>
                <button
                  onClick={() => { setShowContact(false); setContactStatus("idle"); setContactForm({ name: "", email: "", company: "", message: "" }); }}
                  className="mt-6 px-6 py-2 text-sm font-semibold rounded-xl text-white"
                  style={{ backgroundColor: "#2563eb" }}
                >
                  Close
                </button>
              </div>
            ) : (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setContactStatus("sending");
                  try {
                    const res = await fetch("/api/contact", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify(contactForm),
                    });
                    if (!res.ok) throw new Error("Failed");
                    setContactStatus("sent");
                  } catch {
                    setContactStatus("error");
                  }
                }}
                className="flex flex-col gap-4"
              >
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Name *</label>
                  <input required value={contactForm.name} onChange={(e) => setContactForm({ ...contactForm, name: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent" placeholder="Your name" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Email *</label>
                  <input required type="email" value={contactForm.email} onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent" placeholder="you@company.com" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Company</label>
                  <input value={contactForm.company} onChange={(e) => setContactForm({ ...contactForm, company: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent" placeholder="Your company name" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Message *</label>
                  <textarea required rows={3} value={contactForm.message} onChange={(e) => setContactForm({ ...contactForm, message: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-none" placeholder="Tell us about your needs..." />
                </div>
                {contactStatus === "error" && (
                  <p className="text-sm text-red-600">Something went wrong. Please try again.</p>
                )}
                <button type="submit" disabled={contactStatus === "sending"} className="py-3 rounded-xl text-sm font-semibold text-white hover:opacity-90 transition-opacity disabled:opacity-50" style={{ backgroundColor: "#2563eb" }}>
                  {contactStatus === "sending" ? "Sending..." : "Send Message"}
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
