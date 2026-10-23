"use client";

import { notFound } from "next/navigation";
import { XCircle, AlertTriangle, CheckCircle2, FileText } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { summarizePostLogMessage } from "@/lib/posts/failure-summary";

/**
 * Visual harness for the post-detail Activity Log's humanised failure rows.
 * Dev-only, like every /review/harness route.
 *
 * WHY THIS EXISTS: the real Activity Log is behind auth AND needs `PostLog`
 * rows carrying real provider payloads, and `.env.local` points at the
 * PRODUCTION database, so seeding it locally is forbidden. Every row below is
 * a verbatim production-shaped payload held as a fixture.
 *
 * FIDELITY: level 3 for the logic (the REAL `summarizePostLogMessage` is
 * imported, so the sentences can never drift from what ships) plus a copy of
 * the row markup from app/posts/[id]/page.tsx's Activity Log block. If that
 * block's markup changes, change this too.
 *
 * The RIGHT column is what the creator saw before this change — kept side by
 * side so a screenshot proves the difference rather than asserting it.
 */

interface Row {
  id: string;
  level: "INFO" | "WARN" | "ERROR";
  message: string;
  at: string;
}

const ROWS: readonly Row[] = [
  {
    id: "yt",
    level: "ERROR",
    at: "Aug 30, 4:14:02 pm",
    message:
      'Retry failed for target cmti8tzfq0003jv04jyj88ozn: POST_FOR_ME publish failed: Failed to post to Youtube: Failed to start YouTube resumable upload session: 429 Too Many Requests. { "error": { "code": 429, "message": "Quota exceeded for quota metric \'Video Uploads\' and limit \'Video Uploads per day\' of service \'youtube.googleapis.com\' for consumer \'project_number:823315471809\'.", "errors": [ { "message": "Quota exceeded", "domain": "global", "reason": "rateLimitExceeded" } ], "status": "RESOURCE_EXHAUSTED", "details": [ { "@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "RATE_LIMIT_EXCEEDED", "domain": "googleapis.com", "metadata": { "window_start_time": "1788159600", "quota_unit": "1/d/{project}", "quota_metric": "youtube.googleapis.com/uploads" } } ] } } (status 429)',
  },
  {
    id: "tt",
    level: "ERROR",
    at: "Aug 30, 4:12:41 pm",
    message:
      'Retry failed for TIKTOK @spc_T328PgqXW49u: POST_FOR_ME publish failed: Failed to post to TikTok (reached_active_user_cap) | HTTP 429 | API: {"error":{"code":"reached_active_user_cap","message":"reached_active_user_cap"}}',
  },
  {
    id: "cred",
    level: "ERROR",
    at: "Aug 30, 4:09:18 pm",
    message:
      '[1/3] Failed instagram @lucy.makes: POST_FOR_ME publish failed: Error validating access token: The session has been invalidated because the user changed their password or Facebook has changed the session for security reasons. | HTTP 400 | meta_code=190 meta_error_subcode=460 meta_fbtrace_id=AbCdEfGhIjK | API: {"error":{"message":"Error validating access token","type":"OAuthException","code":190,"error_subcode":460,"fbtrace_id":"AbCdEfGhIjK"}}',
  },
  {
    id: "ok",
    level: "INFO",
    at: "Aug 30, 4:08:55 pm",
    message: "2/3 target(s) published — 1 failed",
  },
];

function icon(level: Row["level"]) {
  switch (level) {
    case "ERROR":
      return <XCircle className="w-4 h-4 text-[var(--color-danger)] shrink-0" />;
    case "WARN":
      return <AlertTriangle className="w-4 h-4 text-[var(--color-warning)] shrink-0" />;
    default:
      return <CheckCircle2 className="w-4 h-4 text-[var(--color-success)] shrink-0" />;
  }
}

export default function ActivityLogSummaryHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="space-y-8" data-testid="activity-log-summary-harness">
      <div>
        <h1 className="text-2xl font-bold text-themed">Activity Log — failure rows</h1>
        <p className="mt-1 text-sm text-themed-dim">
          Left: what a creator reads now. Right: the raw row that shipped before.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card className="p-5" data-testid="after">
          <div className="flex items-center gap-2 mb-4">
            <FileText className="w-4 h-4 text-themed-dim" />
            <h3 className="text-sm font-semibold text-themed">Activity Log</h3>
          </div>
          <div className="space-y-2">
            {ROWS.map((log) => {
              const { summary, detail } = summarizePostLogMessage(log.message);
              return (
                <div
                  key={log.id}
                  className="flex items-start gap-3 text-sm p-2.5 rounded-lg bg-[var(--surface-secondary)]"
                >
                  {icon(log.level)}
                  <div className="flex-1 min-w-0">
                    <p className="text-themed-muted">{summary}</p>
                    {detail && (
                      <details className="mt-1">
                        <summary className="cursor-pointer text-[10px] text-themed-dim hover:text-themed-muted">
                          Technical details
                        </summary>
                        <p className="mt-1 whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-themed-dim">
                          {detail}
                        </p>
                      </details>
                    )}
                    <p className="text-[10px] text-themed-dim mt-0.5">{log.at}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>

        <Card className="p-5" data-testid="before">
          <div className="flex items-center gap-2 mb-4">
            <FileText className="w-4 h-4 text-themed-dim" />
            <h3 className="text-sm font-semibold text-themed">Activity Log (before)</h3>
          </div>
          <div className="space-y-2">
            {ROWS.map((log) => (
              <div
                key={log.id}
                className="flex items-start gap-3 text-sm p-2.5 rounded-lg bg-[var(--surface-secondary)]"
              >
                {icon(log.level)}
                <div className="flex-1 min-w-0">
                  <p className="text-themed-muted">{log.message}</p>
                  <p className="text-[10px] text-themed-dim mt-0.5">{log.at}</p>
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
