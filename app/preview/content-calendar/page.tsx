"use client";

import { useState } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Badge } from "@/components/ui/Badge";
import {
  ChevronLeft,
  ChevronRight,
  Instagram,
  Plus,
  Video,
  CalendarDays,
  LayoutGrid,
  List,
} from "lucide-react";

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

const STATUS_COLORS: Record<string, string> = {
  PUBLISHED: "bg-emerald-500/20 border-emerald-500/40",
  SCHEDULED: "bg-blue-600/20 border-blue-600/40",
  FAILED: "bg-red-500/20 border-red-500/40",
};

const STATUS_DOT: Record<string, string> = {
  PUBLISHED: "bg-emerald-400",
  SCHEDULED: "bg-blue-500",
  FAILED: "bg-red-400",
};

// April 2026 calendar data
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// April 2026 starts on Wednesday (index 3)
const FIRST_DAY = 3;
const DAYS_IN_MONTH = 30;

interface CalendarPost {
  title: string;
  time: string;
  status: string;
  platform: "instagram" | "tiktok" | "both";
}

const postsMap: Record<number, CalendarPost[]> = {
  1: [
    { title: "Sunscreen review", time: "9:00 AM", status: "PUBLISHED", platform: "both" },
  ],
  2: [
    { title: "Jacket styling tips", time: "12:00 PM", status: "SCHEDULED", platform: "both" },
  ],
  3: [
    { title: "Protein powder review", time: "10:00 AM", status: "SCHEDULED", platform: "tiktok" },
    { title: "Gym headphones test", time: "3:00 PM", status: "SCHEDULED", platform: "both" },
  ],
  5: [
    { title: "Vitamin C results", time: "9:00 AM", status: "SCHEDULED", platform: "instagram" },
  ],
  7: [
    { title: "Resistance bands workout", time: "11:00 AM", status: "SCHEDULED", platform: "both" },
  ],
  8: [
    { title: "Moisturizer review", time: "2:00 PM", status: "SCHEDULED", platform: "instagram" },
  ],
  10: [
    { title: "Pre-workout comparison", time: "10:00 AM", status: "SCHEDULED", platform: "tiktok" },
  ],
  12: [
    { title: "Hair oil routine", time: "9:00 AM", status: "SCHEDULED", platform: "both" },
    { title: "Blender bottle haul", time: "4:00 PM", status: "SCHEDULED", platform: "tiktok" },
  ],
  14: [
    { title: "Skincare morning routine", time: "8:00 AM", status: "SCHEDULED", platform: "instagram" },
  ],
  15: [
    { title: "Sneaker unboxing", time: "12:00 PM", status: "SCHEDULED", platform: "both" },
  ],
  18: [
    { title: "Yoga mat review", time: "10:00 AM", status: "SCHEDULED", platform: "tiktok" },
  ],
  21: [
    { title: "Desk setup tour", time: "3:00 PM", status: "SCHEDULED", platform: "both" },
  ],
  24: [
    { title: "Face mask review", time: "9:00 AM", status: "SCHEDULED", platform: "instagram" },
  ],
  28: [
    { title: "Gym bag essentials", time: "11:00 AM", status: "SCHEDULED", platform: "both" },
  ],
};

// Past posts marked as published
const pastDays = [1];

export default function PreviewContentCalendar() {
  const [viewMode, setViewMode] = useState<"month" | "week">("month");

  const cells: (number | null)[] = [];
  for (let i = 0; i < FIRST_DAY; i++) cells.push(null);
  for (let d = 1; d <= DAYS_IN_MONTH; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-black dark:text-white">Content Calendar</h1>
          <p className="mt-2 text-themed-muted">Plan and manage your posting schedule.</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg bg-black/5 dark:bg-white/5 border border-themed p-1">
            <button
              onClick={() => setViewMode("month")}
              className={`flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${viewMode === "month" ? "bg-blue-600 text-white" : "text-themed-muted"}`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              Month
            </button>
            <button
              onClick={() => setViewMode("week")}
              className={`flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${viewMode === "week" ? "bg-blue-600 text-white" : "text-themed-muted"}`}
            >
              <List className="h-3.5 w-3.5" />
              Week
            </button>
          </div>
        </div>
      </div>

      <GlassCard>
        {/* Month header */}
        <div className="flex items-center justify-between mb-6">
          <button className="p-2 rounded-lg bg-black/5 dark:bg-white/5 border border-themed hover:bg-black/10 dark:hover:bg-white/10 transition-colors">
            <ChevronLeft className="h-4 w-4 text-themed-muted" />
          </button>
          <h2 className="text-xl font-bold text-themed">April 2026</h2>
          <button className="p-2 rounded-lg bg-black/5 dark:bg-white/5 border border-themed hover:bg-black/10 dark:hover:bg-white/10 transition-colors">
            <ChevronRight className="h-4 w-4 text-themed-muted" />
          </button>
        </div>

        {/* Day headers */}
        <div className="grid grid-cols-7 mb-2">
          {DAYS.map((d) => (
            <div key={d} className="text-center text-xs font-medium text-themed-dim py-2">
              {d}
            </div>
          ))}
        </div>

        {/* Calendar grid */}
        <div className="grid grid-cols-7 gap-px bg-themed/10 rounded-xl overflow-hidden border border-themed">
          {cells.map((day, i) => {
            const posts = day ? postsMap[day] ?? [] : [];
            const isToday = day === 2;
            return (
              <div
                key={i}
                className={`min-h-[120px] p-2 transition-colors ${
                  day ? "bg-white dark:bg-[var(--background)] hover:bg-blue-50/50 dark:hover:bg-white/[0.02]" : "bg-black/[0.02] dark:bg-white/[0.01]"
                }`}
              >
                {day && (
                  <>
                    <div className="flex items-center justify-between mb-1">
                      <span className={`text-xs font-medium ${isToday ? "bg-blue-600 text-white w-6 h-6 rounded-full flex items-center justify-center" : "text-themed-muted"}`}>
                        {day}
                      </span>
                      {posts.length === 0 && (
                        <Plus className="h-3 w-3 text-themed-dim opacity-0 group-hover:opacity-100" />
                      )}
                    </div>
                    <div className="space-y-1">
                      {posts.map((post, j) => (
                        <div
                          key={j}
                          className={`rounded-lg border px-1.5 py-1 text-[10px] leading-tight cursor-pointer ${
                            STATUS_COLORS[post.status] ?? "bg-black/5 border-themed"
                          }`}
                        >
                          <div className="flex items-center gap-1 mb-0.5">
                            <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[post.status]}`} />
                            <span className="text-themed-dim">{post.time}</span>
                          </div>
                          <p className="text-themed font-medium truncate">{post.title}</p>
                          <div className="flex items-center gap-1 mt-0.5">
                            {(post.platform === "instagram" || post.platform === "both") && (
                              <Instagram className="w-2.5 h-2.5 text-blue-400" />
                            )}
                            {(post.platform === "tiktok" || post.platform === "both") && (
                              <TikTokIcon className="w-2.5 h-2.5 text-themed-muted" />
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>

        {/* Legend */}
        <div className="flex items-center gap-6 mt-4 pt-4 border-t border-themed">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
            <span className="text-xs text-themed-muted">Published</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-blue-500" />
            <span className="text-xs text-themed-muted">Scheduled</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-red-400" />
            <span className="text-xs text-themed-muted">Failed</span>
          </div>
          <span className="ml-auto text-xs text-themed-dim">16 posts this month</span>
        </div>
      </GlassCard>
    </div>
  );
}
