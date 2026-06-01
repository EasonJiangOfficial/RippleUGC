"use client";

// (hidden: auto-warmup feature disabled in UI)
// The Engagement page surfaced the auto-warmup bot (session history, live
// viewer, "Start Warmup"). The product owner removed warmup/engagement from
// the UI. Backend/worker logic is intact; this route now just redirects to
// the dashboard so a direct URL hit never shows the warmup UI.
//
// The full original implementation is preserved (line-commented) below so it
// can be restored verbatim if the feature comes back.

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function EngagementPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/dashboard");
  }, [router]);
  return null;
}

// ─── Original implementation (hidden: auto-warmup feature disabled in UI) ────
//
// "use client";
//
// import { useEffect, useState, useRef, useCallback } from "react";
// import Link from "next/link";
// import { GlassCard } from "@/components/ui/GlassCard";
// import { Spinner } from "@/components/ui/Spinner";
// import { Badge } from "@/components/ui/Badge";
// import { motion, AnimatePresence } from "framer-motion";
// import {
//   Zap,
//   Eye,
//   Heart,
//   MessageCircle,
//   UserPlus,
//   Share2,
//   Link2,
//   Clock,
//   Calendar,
//   Activity,
//   Instagram,
//   Sparkles,
//   Play,
//   X,
//   Monitor,
// } from "lucide-react";
// import { TikTokIcon } from "@/components/ui/PlatformIcon";
// import { useToast } from "@/lib/toast-context";
// import { format } from "date-fns";
//
// // ─── Types ──────────────────────────────────────────────────────────────────
//
// interface SessionActionCounts {
//   watched: number;
//   liked: number;
//   commented: number;
//   followed: number;
//   reshared: number;
//   copied: number;
// }
//
// interface EngagementSession {
//   id: string;
//   platform: "INSTAGRAM" | "TIKTOK";
//   username: string;
//   sessionType: string;
//   status: string;
//   startedAt: string | null;
//   endedAt: string | null;
//   durationMs: number;
//   actionCounts: SessionActionCounts;
//   recordingUrl: string | null;
//   createdAt: string;
// }
//
// interface EngagementStats {
//   totalSessions: number;
//   totalWatched: number;
//   avgDurationMs: number;
//   thisWeekSessions: number;
// }
//
// interface EngagementData {
//   stats: EngagementStats;
//   sessions: EngagementSession[];
// }
//
// interface ConnectedAccount {
//   id: string;
//   platform: "INSTAGRAM" | "TIKTOK";
//   username: string;
//   autoWarmup: boolean;
//   browserCookies: boolean; // true if cookies are linked
// }
//
// // ─── Helpers ────────────────────────────────────────────────────────────────
//
// function formatDuration(ms: number): string {
//   if (ms <= 0) return "--";
//   const totalSec = Math.round(ms / 1000);
//   const min = Math.floor(totalSec / 60);
//   const sec = totalSec % 60;
//   if (min === 0) return `${sec}s`;
//   return `${min}m ${sec}s`;
// }
//
// function formatSessionType(type: string): string {
//   switch (type) {
//     case "pre-post":
//       return "Pre-post";
//     case "post-post":
//       return "Post-post";
//     case "manual":
//       return "Manual";
//     default:
//       return type;
//   }
// }
//
// function statusVariant(status: string): "success" | "error" | "warning" | "default" {
//   switch (status) {
//     case "COMPLETED":
//       return "success";
//     case "FAILED":
//       return "error";
//     case "RUNNING":
//       return "warning";
//     default:
//       return "default";
//   }
// }
//
// // ─── Component ──────────────────────────────────────────────────────────────
//
// export default function EngagementPage() {
//   const toast = useToast();
//   const [data, setData] = useState<EngagementData | null>(null);
//   const [isLoading, setIsLoading] = useState(true);
//   const [isPro, setIsPro] = useState(false);
//   const [planLoading, setPlanLoading] = useState(true);
//
//   // Start warmup modal
//   const [showStartModal, setShowStartModal] = useState(false);
//   const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
//   const [startingAccount, setStartingAccount] = useState<string | null>(null);
//
//   // Live viewer
//   const [liveSessionId, setLiveSessionId] = useState<string | null>(null);
//   const [liveScreenshot, setLiveScreenshot] = useState<string | null>(null);
//   const liveSourceRef = useRef<EventSource | null>(null);
//
//   useEffect(() => {
//     fetch("/api/user/plan")
//       .then((r) => (r.ok ? r.json() : null))
//       .then((d) => {
//         setIsPro(d?.isPro || d?.trial?.isTrialing || false);
//       })
//       .catch(() => {})
//       .finally(() => setPlanLoading(false));
//   }, []);
//
//   const loadSessions = useCallback(() => {
//     fetch("/api/engagement/sessions")
//       .then((res) => {
//         if (!res.ok) throw new Error("Failed to load engagement data");
//         return res.json();
//       })
//       .then(setData)
//       .catch((err) => {
//         toast.error(err.message || "Failed to load engagement data");
//       })
//       .finally(() => setIsLoading(false));
//   }, []);
//
//   useEffect(() => { loadSessions(); }, [loadSessions]);
//
//   // Fetch accounts when start modal opens
//   useEffect(() => {
//     if (!showStartModal) return;
//     fetch("/api/accounts")
//       .then((r) => r.ok ? r.json() : [])
//       .then((accs: Array<{ id: string; platform: string; username: string; autoWarmup: boolean; browserCookies: unknown }>) => {
//         setAccounts(
//           accs
//             .filter((a) => a.platform === "INSTAGRAM" || a.platform === "TIKTOK")
//             .map((a) => ({
//               id: a.id,
//               platform: a.platform as "INSTAGRAM" | "TIKTOK",
//               username: a.username,
//               autoWarmup: a.autoWarmup,
//               browserCookies: !!a.browserCookies,
//             }))
//         );
//       })
//       .catch(() => toast.error("Failed to load accounts"));
//   }, [showStartModal]);
//
//   async function handleStartWarmup(accountId: string, record: boolean) {
//     setStartingAccount(accountId);
//     try {
//       const res = await fetch("/api/engagement/warmup", {
//         method: "POST",
//         headers: { "Content-Type": "application/json" },
//         body: JSON.stringify({ accountId, record }),
//       });
//       const data = await res.json();
//       if (!res.ok) throw new Error(data.error ?? "Failed to start warmup");
//
//       toast.success("Warmup session started");
//       setShowStartModal(false);
//       loadSessions();
//
//       // Open live viewer
//       if (data.sessionId) {
//         openLiveViewer(data.sessionId);
//       }
//     } catch (err: unknown) {
//       toast.error(err instanceof Error ? err.message : "Failed to start warmup");
//     } finally {
//       setStartingAccount(null);
//     }
//   }
//
//   function openLiveViewer(sessionId: string) {
//     // Close any existing connection
//     liveSourceRef.current?.close();
//
//     setLiveSessionId(sessionId);
//     setLiveScreenshot(null);
//
//     const es = new EventSource(`/api/engagement/warmup/${sessionId}/live`);
//     liveSourceRef.current = es;
//
//     es.onmessage = (event) => {
//       try {
//         const data = JSON.parse(event.data);
//         if (data.screenshot) {
//           setLiveScreenshot(`data:image/jpeg;base64,${data.screenshot}`);
//         }
//         if (data.status === "COMPLETED" || data.status === "FAILED") {
//           es.close();
//           loadSessions();
//         }
//       } catch { /* ignore parse errors */ }
//     };
//
//     es.onerror = () => {
//       es.close();
//       setLiveSessionId(null);
//     };
//   }
//
//   function closeLiveViewer() {
//     liveSourceRef.current?.close();
//     setLiveSessionId(null);
//     setLiveScreenshot(null);
//     loadSessions();
//   }
//
//   if (isLoading || planLoading) {
//     return (
//       <div className="flex h-[50vh] items-center justify-center">
//         <Spinner size="lg" />
//       </div>
//     );
//   }
//
//   const stats = data?.stats ?? {
//     totalSessions: 0,
//     totalWatched: 0,
//     avgDurationMs: 0,
//     thisWeekSessions: 0,
//   };
//   const sessions = data?.sessions ?? [];
//
//   const statCards = [
//     {
//       label: "Total Sessions",
//       value: stats.totalSessions.toLocaleString(),
//       icon: Activity,
//       color: "text-blue-500",
//     },
//     {
//       label: "Videos Watched",
//       value: stats.totalWatched.toLocaleString(),
//       icon: Eye,
//       color: "text-blue-400",
//     },
//     {
//       label: "Avg Session Duration",
//       value: formatDuration(stats.avgDurationMs),
//       icon: Clock,
//       color: "text-cyan-500",
//     },
//     {
//       label: "This Week",
//       value: stats.thisWeekSessions.toLocaleString(),
//       icon: Calendar,
//       color: "text-emerald-400",
//     },
//   ];
//
//   const pageContent = (
//     <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
//       <div className="flex items-center justify-between">
//         <div>
//           <h1 className="text-2xl font-bold text-themed">
//             Engagement
//           </h1>
//           <p className="mt-1 text-sm text-themed-muted">
//             Warmup bot session history and analytics
//           </p>
//         </div>
//         <button
//           type="button"
//           onClick={() => setShowStartModal(true)}
//           className="flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-500 transition-colors"
//         >
//           <Play className="w-4 h-4" />
//           Start Warmup
//         </button>
//       </div>
//
//       {/* Stats */}
//       <div className="surface-card p-0 overflow-hidden">
//         <div className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-[var(--glass-border)]">
//           {statCards.map((stat, i) => {
//             const Icon = stat.icon;
//             return (
//               <motion.div
//                 key={stat.label}
//                 className="flex items-center gap-3 p-4"
//                 initial={{ opacity: 0 }}
//                 animate={{ opacity: 1 }}
//                 transition={{ delay: i * 0.04 }}
//               >
//                 <Icon className={`h-4 w-4 shrink-0 ${stat.color}`} />
//                 <div className="min-w-0">
//                   <p className="text-xs text-themed-dim truncate">{stat.label}</p>
//                   <p className="text-lg font-semibold text-themed tabular-nums">{stat.value}</p>
//                 </div>
//               </motion.div>
//             );
//           })}
//         </div>
//       </div>
//
//       {/* Session History */}
//       {sessions.length === 0 ? (
//         <GlassCard className="p-12 text-center">
//           <Zap className="w-12 h-12 mx-auto mb-4 text-themed-dim" />
//           <p className="text-lg text-themed-dim">No warmup sessions yet.</p>
//           <p className="text-sm text-themed-dim mt-1">
//             Enable Auto Warmup on your connected accounts and schedule a post to see sessions here.
//           </p>
//         </GlassCard>
//       ) : (
//         <GlassCard className="overflow-hidden">
//           <div className="px-6 py-4 border-b border-themed">
//             <h2 className="text-lg font-semibold text-themed">Session History</h2>
//           </div>
//           <div className="overflow-x-auto">
//             <table className="w-full text-sm">
//               <thead>
//                 <tr className="border-b border-themed">
//                   <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Date / Time</th>
//                   <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Platform</th>
//                   <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Type</th>
//                   <th className="text-right px-4 py-3 text-xs text-themed-dim font-medium">Duration</th>
//                   <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Actions</th>
//                   <th className="text-center px-4 py-3 text-xs text-themed-dim font-medium">Recording</th>
//                   <th className="text-center px-4 py-3 text-xs text-themed-dim font-medium">Status</th>
//                 </tr>
//               </thead>
//               <tbody>
//                 {sessions.map((s, i) => (
//                   <motion.tr
//                     key={s.id}
//                     initial={{ opacity: 0 }}
//                     animate={{ opacity: 1 }}
//                     transition={{ delay: i * 0.02 }}
//                     className="border-b border-themed last:border-0 hover:bg-black/3 dark:hover:bg-white/3 transition-all"
//                   >
//                     <td className="px-4 py-3 text-themed-muted whitespace-nowrap">
//                       <div className="flex flex-col">
//                         <span>{format(new Date(s.createdAt), "MMM d, yyyy")}</span>
//                         <span className="text-xs text-themed-dim">
//                           {format(new Date(s.createdAt), "h:mm a")}
//                         </span>
//                       </div>
//                     </td>
//                     <td className="px-4 py-3">
//                       <div className="flex items-center gap-2">
//                         {s.platform === "INSTAGRAM" ? (
//                           <Instagram className="w-4 h-4 text-[var(--color-instagram)]" />
//                         ) : (
//                           <TikTokIcon className="w-4 h-4 text-themed" />
//                         )}
//                         <span className="text-themed text-xs">@{s.username}</span>
//                       </div>
//                     </td>
//                     <td className="px-4 py-3">
//                       <Badge variant="glass">{formatSessionType(s.sessionType)}</Badge>
//                     </td>
//                     <td className="px-4 py-3 text-right text-themed tabular-nums">
//                       {formatDuration(s.durationMs)}
//                     </td>
//                     <td className="px-4 py-3">
//                       <div className="flex flex-wrap items-center gap-1.5">
//                         {s.actionCounts.watched > 0 && (
//                           <span className="inline-flex items-center gap-1 text-xs text-themed-muted bg-black/5 dark:bg-white/5 rounded-md px-1.5 py-0.5" title="Watched">
//                             <Eye className="w-3 h-3" />
//                             {s.actionCounts.watched}
//                           </span>
//                         )}
//                         {s.actionCounts.liked > 0 && (
//                           <span className="inline-flex items-center gap-1 text-xs text-themed-muted bg-black/5 dark:bg-white/5 rounded-md px-1.5 py-0.5" title="Liked">
//                             <Heart className="w-3 h-3" />
//                             {s.actionCounts.liked}
//                           </span>
//                         )}
//                         {s.actionCounts.commented > 0 && (
//                           <span className="inline-flex items-center gap-1 text-xs text-themed-muted bg-black/5 dark:bg-white/5 rounded-md px-1.5 py-0.5" title="Commented">
//                             <MessageCircle className="w-3 h-3" />
//                             {s.actionCounts.commented}
//                           </span>
//                         )}
//                         {s.actionCounts.copied > 0 && (
//                           <span className="inline-flex items-center gap-1 text-xs text-themed-muted bg-black/5 dark:bg-white/5 rounded-md px-1.5 py-0.5" title="Copied Link">
//                             <Link2 className="w-3 h-3" />
//                             {s.actionCounts.copied}
//                           </span>
//                         )}
//                         {s.actionCounts.reshared > 0 && (
//                           <span className="inline-flex items-center gap-1 text-xs text-themed-muted bg-black/5 dark:bg-white/5 rounded-md px-1.5 py-0.5" title="Reposted">
//                             <Share2 className="w-3 h-3" />
//                             {s.actionCounts.reshared}
//                           </span>
//                         )}
//                         {s.actionCounts.followed > 0 && (
//                           <span className="inline-flex items-center gap-1 text-xs text-themed-muted bg-black/5 dark:bg-white/5 rounded-md px-1.5 py-0.5" title="Followed">
//                             <UserPlus className="w-3 h-3" />
//                             {s.actionCounts.followed}
//                           </span>
//                         )}
//                         {Object.values(s.actionCounts).every((v) => v === 0) && (
//                           <span className="text-xs text-themed-dim">--</span>
//                         )}
//                       </div>
//                     </td>
//                     <td className="px-4 py-3 text-center">
//                       {s.recordingUrl ? (
//                         <a
//                           href={s.recordingUrl}
//                           target="_blank"
//                           rel="noopener noreferrer"
//                           className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 transition-colors"
//                         >
//                           <Play className="w-3 h-3" />
//                           Watch
//                         </a>
//                       ) : (
//                         <span className="text-xs text-themed-dim">--</span>
//                       )}
//                     </td>
//                     <td className="px-4 py-3 text-center">
//                       <Badge variant={statusVariant(s.status)}>
//                         {s.status.charAt(0) + s.status.slice(1).toLowerCase()}
//                       </Badge>
//                     </td>
//                   </motion.tr>
//                 ))}
//               </tbody>
//             </table>
//           </div>
//         </GlassCard>
//       )}
//     </div>
//   );
//
//   const startModal = showStartModal && (
//     <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => setShowStartModal(false)}>
//       <motion.div
//         initial={{ opacity: 0, scale: 0.95 }}
//         animate={{ opacity: 1, scale: 1 }}
//         className="surface-card w-full max-w-md mx-4 p-6 rounded-2xl"
//         onClick={(e) => e.stopPropagation()}
//       >
//         <div className="flex items-center justify-between mb-4">
//           <h2 className="text-lg font-semibold text-themed">Start Warmup Session</h2>
//           <button type="button" onClick={() => setShowStartModal(false)} className="p-1 text-themed-muted hover:text-themed">
//             <X className="w-5 h-5" />
//           </button>
//         </div>
//         {accounts.length === 0 ? (
//           <p className="text-sm text-themed-muted py-4">No accounts with cookies linked. Link cookies on the Accounts page first.</p>
//         ) : (
//           <div className="space-y-2">
//             {accounts.map((acc) => (
//               <button
//                 key={acc.id}
//                 type="button"
//                 disabled={!acc.browserCookies || startingAccount === acc.id}
//                 onClick={() => handleStartWarmup(acc.id, true)}
//                 className="w-full flex items-center justify-between p-3 rounded-xl border border-themed hover:bg-black/5 dark:hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
//               >
//                 <div className="flex items-center gap-3">
//                   {acc.platform === "INSTAGRAM" ? (
//                     <Instagram className="w-5 h-5 text-[var(--color-instagram)]" />
//                   ) : (
//                     <TikTokIcon className="w-5 h-5 text-themed" />
//                   )}
//                   <div className="text-left">
//                     <p className="text-sm font-medium text-themed">@{acc.username}</p>
//                     {!acc.browserCookies && (
//                       <p className="text-xs text-red-400">No cookies linked</p>
//                     )}
//                   </div>
//                 </div>
//                 <div className="flex items-center gap-2">
//                   {startingAccount === acc.id ? (
//                     <Spinner size="sm" />
//                   ) : (
//                     <Play className="w-4 h-4 text-themed-muted" />
//                   )}
//                 </div>
//               </button>
//             ))}
//           </div>
//         )}
//       </motion.div>
//     </div>
//   );
//
//   const liveViewer = liveSessionId && (
//     <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm" onClick={closeLiveViewer}>
//       <motion.div
//         initial={{ opacity: 0, scale: 0.95 }}
//         animate={{ opacity: 1, scale: 1 }}
//         className="relative w-full max-w-sm mx-4"
//         onClick={(e) => e.stopPropagation()}
//       >
//         <div className="flex items-center justify-between mb-3">
//           <div className="flex items-center gap-2">
//             <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
//             <span className="text-sm font-medium text-white">Live Warmup</span>
//           </div>
//           <button type="button" onClick={closeLiveViewer} className="p-1 text-white/60 hover:text-white">
//             <X className="w-5 h-5" />
//           </button>
//         </div>
//         <div className="rounded-2xl overflow-hidden bg-black aspect-[9/16] flex items-center justify-center">
//           {liveScreenshot ? (
//             <img src={liveScreenshot} alt="Live warmup view" className="w-full h-full object-contain" />
//           ) : (
//             <div className="text-center">
//               <Monitor className="w-8 h-8 text-white/30 mx-auto mb-2" />
//               <p className="text-sm text-white/40">Waiting for feed...</p>
//               <Spinner size="sm" className="mt-3" />
//             </div>
//           )}
//         </div>
//       </motion.div>
//     </div>
//   );
//
//   if (!isPro) {
//     return (
//       <div className="relative">
//         <div className="absolute inset-0 z-10 flex items-center justify-center">
//           <div className="text-center">
//             <div className="mx-auto mb-4 p-4 rounded-2xl bg-blue-600/10 border border-blue-600/20 w-fit">
//               <Zap className="w-8 h-8 text-blue-500" />
//             </div>
//             <h2 className="text-xl font-bold text-themed mb-2">
//               Engagement Warmup is a Pro Feature
//             </h2>
//             <p className="text-sm text-themed-muted mb-4 max-w-md">
//               Upgrade to Pro to access automatic account warmup, session analytics, and recording.
//             </p>
//             <Link
//               href="/pricing"
//               className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-500 transition-colors"
//             >
//               <Sparkles className="w-4 h-4" />
//               Upgrade to Pro
//             </Link>
//           </div>
//         </div>
//         <div className="pointer-events-none grayscale opacity-40 select-none">
//           {pageContent}
//         </div>
//       </div>
//     );
//   }
//
//   return (
//     <>
//       {pageContent}
//       {startModal}
//       {liveViewer}
//     </>
//   );
// }
//
