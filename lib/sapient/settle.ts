/**
 * Settle a pending Sapient scan: re-fetch from the API (never trust a webhook
 * body), derive scores/insights, and persist. Idempotent + shared by the
 * webhook and the worker poll-sweep. Returns the settled status (or null when
 * the scan is unknown / already terminal).
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getScan } from "./client";
import { deriveScan } from "./derive";
import type { ScanStatus } from "./types";

const asJson = (v: unknown): Prisma.InputJsonValue =>
  (v ?? Prisma.JsonNull) as Prisma.InputJsonValue;

export async function settleScanById(
  scanId: string,
): Promise<ScanStatus | null> {
  const row = await prisma.sapientScan.findUnique({
    where: { scanId },
    select: { status: true },
  });
  if (!row) return null;
  if (row.status === "COMPLETE" || row.status === "FAILED") {
    return row.status as ScanStatus; // already settled — idempotent no-op
  }

  const scan = await getScan(scanId);
  const derived = deriveScan(scan);

  await prisma.sapientScan.update({
    where: { scanId },
    data: {
      status: derived.status,
      overallScore: derived.overallScore,
      grade: derived.grade,
      durationSec: derived.durationSec,
      summary: derived.summary,
      timeline: asJson(scan.timeline),
      moments: asJson(scan.moments),
      manipulation: asJson(scan.manipulation),
      buyMoments: asJson(scan.buy_moments),
      viewOutlookTier: derived.viewOutlookTier,
      viewOutlookLeaning: derived.viewOutlookLeaning,
      engagementScore: derived.engagementScore,
      buyIntentScore: derived.buyIntentScore,
      persuasionScore: derived.persuasionScore,
      insights: asJson(derived.insights),
      calibrationVersion: derived.calibrationVersion,
      completedAt: derived.status === "COMPLETE" ? new Date() : null,
      errorMessage:
        derived.status === "FAILED"
          ? (scan.summary ?? "Scan failed").slice(0, 500)
          : null,
    },
  });
  return derived.status;
}
