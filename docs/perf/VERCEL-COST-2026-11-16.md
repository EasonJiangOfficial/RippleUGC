# Vercel cost — 2026-11-16

Owner, 2026-11-16, with the "Infrastructure usage" screenshot ($105.36 subtotal): "optimize this stuff"

## Where the money went (Oct 9 – Nov 8, `vercel usage --group-by project`)

The $105 is the whole team, not one project.

| Line | ripple-ugc | user-generated-motion |
|---|---|---|
| Build CPU | $42.20 | $13.91 |
| Observability events | $2.98 | $16.81 |
| Fluid memory | $3.32 | $7.86 |
| Fast Origin Transfer | $9.68 | $0.22 |
| **Project total** | **$63.24** | **$41.70** |

- **ripple-ugc builds:**
  - 368 builds in 30 days, on the Enhanced machine (8 vCPU).
  - A build takes about 177 s.
  - 82 s of that is `Running TypeScript`.
- **Observability Plus** was turned off on 2026-11-16 at 18:47Z.

## What shipped (PR #1930, squash 2476d08ce)

**Previews skip `next build`'s type-check; production keeps it.**
- The setting is `ignoreBuildErrors: VERCEL_ENV !== "production"`.
- The pre-push gate type-checks every push.

**Ignored Build Step** (`scripts/vercel-ignore-build-cli.mjs`).
- It skips a preview when only tests, docs or QA files changed.
- It builds for production, for `main`, and on any error.

**Other fixes:**
- `/api/videos/[id]/stream` returns a 302 to a 6 h presigned S3 URL. It no longer buffers the file in function memory.
- The middleware skips `public/landing/` assets.
- Hidden tabs stop or slow their polling (`lib/hooks/poll-while-visible.ts`).
- The coach refresh waits 8 s inline instead of 45 s.
- The price-restore cron no longer logs plain skips.

## Levers only the owner can pull

| Lever | Where | Trade |
|---|---|---|
| Build machine Enhanced → Standard | Project → Settings → Build | Cheaper per minute. Each build is slower. |
| Preview deployments off for non-main branches | Project → Settings → Git | No preview URL per PR. |
| UGM observability and memory | user-generated-motion project | Belongs to that project's own session. |
| Observability Plus stays off | Team → Observability | Less log history and fewer query tools. |

## Ignored-preview probe (PR #1931)

The first push of this branch built a preview, because a branch's first deploy always builds. The second push changed only this file, so the Ignored Build Step should skip its preview. CLAUDE.md records what GitHub's `Vercel` check showed.
