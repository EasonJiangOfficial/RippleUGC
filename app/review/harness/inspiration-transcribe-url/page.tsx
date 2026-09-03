"use client";

import { notFound } from "next/navigation";
import { TranscribeUrlPanelStates } from "@/e2e/visual/harness-components/TranscribeUrlPanelStates";

/**
 * Visual-verification harness — the standalone inspiration transcription tool
 * (`components/inspiration/TranscribeUrlPanel.tsx`) in every state it has:
 * empty, in-flight poll, transcript, an exhausted daily ASR budget, the TikTok
 * download-quota refusal, and a private/deleted post. See
 * `e2e/visual/README.md`.
 *
 * Gated out of production builds exactly like every other harness route: this
 * only renders under `next dev`, and it renders the REAL panel against a
 * stubbed `fetch` — nothing here reaches an endpoint or the database.
 */
export default function InspirationTranscribeUrlHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <TranscribeUrlPanelStates />;
}
