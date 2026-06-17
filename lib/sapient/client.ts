/**
 * Sapient brain-response REST client (server-side only).
 *
 * Host is `www.thesapientcompany.com` — `api.thesapientcompany.com` is docs and
 * 404s on POST (backtest gotcha). Bearer `sk_…` auth; the key is read at call
 * time and NEVER logged. Request shape matches the validated backtest scripts.
 */
import { sapientScanSchema, type SapientScan } from "./types";
import { LENSES } from "./features";

const SAPIENT_BASE = "https://www.thesapientcompany.com/api/v1";

/** Per-scan cost in cents (Mary generalist vs Qualia video-specialist). */
export const SCAN_COST_CENTS = { mary: 50, qualia: 100 } as const;
export type SapientModel = keyof typeof SCAN_COST_CENTS;

export class SapientApiError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "SapientApiError";
    this.status = status;
  }
}

/** Read + lightly validate the API key. Throws (never logs the value). */
export function getSapientApiKey(): string {
  const key = process.env.SAPIENT_API_KEY;
  if (!key || !key.startsWith("sk_")) {
    throw new SapientApiError(
      "SAPIENT_API_KEY is missing or invalid — set the real sk_live_… key.",
    );
  }
  return key;
}

export interface SubmitScanParams {
  videoUrl: string;
  model?: SapientModel;
  /** Completion callback (we still re-fetch — never trust the webhook body). */
  webhookUrl?: string;
  includeFmri?: boolean;
}

/**
 * Submit a video for scanning. Returns the Sapient `scan_id` (the scan runs
 * async — poll getScan / wait for the webhook). Requests all 7 lenses +
 * reasons + benchmark + raw activations (for our brain viz).
 */
export async function submitScan(
  params: SubmitScanParams,
): Promise<{ scanId: string }> {
  const res = await fetch(`${SAPIENT_BASE}/scans`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${getSapientApiKey()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      input: { type: "video", video_url: params.videoUrl },
      model: params.model ?? "qualia",
      lenses: [...LENSES],
      options: {
        include_reasons: true,
        include_benchmark: true,
        include_raw: true,
        include_fmri: params.includeFmri ?? false,
      },
      ...(params.webhookUrl ? { webhook_url: params.webhookUrl } : {}),
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new SapientApiError(
      `Sapient submit failed (${res.status}): ${body.slice(0, 200)}`,
      res.status,
    );
  }

  const body = (await res.json().catch(() => null)) as {
    scan_id?: string;
  } | null;
  if (!body?.scan_id) {
    throw new SapientApiError("Sapient submit returned no scan_id");
  }
  return { scanId: body.scan_id };
}

/** Fetch + zod-validate a scan by id (poll / webhook re-fetch path). */
export async function getScan(scanId: string): Promise<SapientScan> {
  const res = await fetch(
    `${SAPIENT_BASE}/scans/${encodeURIComponent(scanId)}`,
    { headers: { Authorization: `Bearer ${getSapientApiKey()}` } },
  );
  if (!res.ok) {
    throw new SapientApiError(
      `Sapient get-scan failed (${res.status})`,
      res.status,
    );
  }
  return sapientScanSchema.parse(await res.json());
}
