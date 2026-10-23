import { z } from "zod";

const measurementTime = z.string().datetime({ offset: true });

export function prepareSwelloMetrics(
  stats: unknown, measuredAt: string | null, now: Date, lastAcceptedAt: Date | null,
): { measuredAt: Date; views: number | null; likes: number | null; comments: number | null } | null {
  if (!measurementTime.safeParse(measuredAt).success || !measuredAt) return null;
  const timestamp = new Date(measuredAt);
  if (!Number.isFinite(timestamp.getTime()) || !Number.isFinite(now.getTime()) || timestamp > now) return null;
  if (lastAcceptedAt && (!Number.isFinite(lastAcceptedAt.getTime()) || timestamp <= lastAcceptedAt)) return null;
  if (!stats || typeof stats !== "object" || Array.isArray(stats)) return null;
  const values = stats as Record<string, unknown>;
  const counter = (v: unknown): v is number | null => v === null || (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 2147483647);
  if (!counter(values.views) || !counter(values.likes) || !counter(values.comments)) return null;
  if (values.views === null && values.likes === null && values.comments === null) return null;
  return { measuredAt: timestamp, views: values.views, likes: values.likes, comments: values.comments };
}
