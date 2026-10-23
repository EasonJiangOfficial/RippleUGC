/**
 * One look for every server-rendered connect page (owner, 2026-10-22: "all
 * these connection screens need to be less wordy express it in terms of ui").
 * Used by the account-choice interstitial (lib/oauth-pfm-return.ts), the
 * in-app-browser page (lib/oauth-webview.ts) and the callback result page
 * (lib/oauth-callback.ts). Plain CSS only: these pages are served from
 * /api/oauth, carry no forms or brand logos, and only the callback page runs a
 * (nonce'd) script.
 */
export const CONNECT_PAGE_CSS = `
      :root { --ink: #111827; --muted: #6b7280; --line: #e5e7eb; --plate: #f9fafb; --bg: #fff; --chip: #e5e7eb; --edge: #d1d5db; --bad: #dc2626; }
      * { box-sizing: border-box; }
      body { font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; padding: 40px 16px; color: var(--ink); background: var(--bg); -webkit-font-smoothing: antialiased; }
      main { max-width: 400px; margin: 0 auto; }
      h1 { font-size: 22px; line-height: 1.2; letter-spacing: -0.01em; margin: 0 0 6px; }
      p { font-size: 14px; line-height: 1.5; color: var(--muted); margin: 0; }
      .lede { margin: 0 0 20px; }
      .card { background: var(--plate); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; margin: 0 0 20px; }
      .checks { list-style: none; margin: 0; padding: 0; }
      .checks li { display: flex; align-items: center; gap: 10px; font-size: 14px; line-height: 1.35; padding: 6px 0; }
      .ck { flex: none; }
      .ck circle { fill: var(--ink); }
      .ck path { stroke: var(--bg); }
      .steps { list-style: none; margin: 0; padding: 0; counter-reset: step; }
      .steps li { display: flex; align-items: center; gap: 10px; font-size: 14px; line-height: 1.35; padding: 6px 0; counter-increment: step; }
      .steps li::before { content: counter(step); flex: none; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--ink); color: var(--bg); font-size: 12px; font-weight: 600; }
      .status { display: block; margin: 0 0 16px; }
      .status circle { fill: var(--ink); }
      .status.bad circle { fill: var(--bad); }
      .status path { stroke: var(--bg); }
      .foot { font-size: 12px; margin: 8px 0 0; padding-top: 10px; border-top: 1px solid var(--line); }
      a.primary { display: flex; align-items: center; justify-content: center; width: 100%; min-height: 48px; padding: 0 16px; border-radius: 10px; background: var(--ink); color: var(--bg); text-decoration: none; font-size: 15px; font-weight: 600; }
      a.primary:focus-visible, a.secondary:focus-visible, summary:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
      .hint { font-size: 13px; text-align: center; margin: 10px 0 28px; }
      .more { border-top: 1px solid var(--line); }
      details { border-bottom: 1px solid var(--line); }
      summary { display: flex; align-items: center; justify-content: space-between; min-height: 48px; cursor: pointer; list-style: none; font-size: 14px; font-weight: 500; color: var(--ink); }
      summary::-webkit-details-marker { display: none; }
      summary::after { content: ""; width: 7px; height: 7px; border-right: 1.5px solid var(--muted); border-bottom: 1.5px solid var(--muted); transform: rotate(45deg); margin: -4px 4px 0 12px; }
      details[open] summary::after { transform: rotate(-135deg); margin-top: 4px; }
      .body { padding: 0 0 16px; display: grid; gap: 10px; }
      .body p, .body ol { font-size: 13px; line-height: 1.5; color: var(--muted); margin: 0; }
      .body ol { padding-left: 18px; display: grid; gap: 4px; }
      a.secondary { display: inline-flex; align-items: center; justify-content: center; justify-self: start; min-height: 44px; padding: 0 14px; border-radius: 10px; border: 1px solid var(--edge); color: var(--ink); text-decoration: none; font-size: 13px; font-weight: 600; }
      a.secondary.wide { display: flex; width: 100%; min-height: 48px; margin: 0 0 20px; font-size: 15px; }
      code { display: block; word-break: break-all; user-select: all; -webkit-user-select: all; font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--chip); color: var(--ink); padding: 10px 12px; border-radius: 8px; }
      @media (prefers-color-scheme: dark) {
        :root { --ink: #f4f4f5; --muted: #a1a1aa; --line: #27272a; --plate: #18181b; --bg: #0b0b0c; --chip: #27272a; --edge: #3f3f46; --bad: #f87171; }
      }
    `;

/** Human labels for the platform slugs the connect routes pass around. */
export const CONNECT_PLATFORM_LABELS: Readonly<Record<string, string>> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
  facebook: "Facebook",
  "google-drive": "Google Drive",
};
