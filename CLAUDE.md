# RippleUGC (Auto-Poster)

## Commands
- `npm run dev` — Next.js dev server
- `npm run build` — production build
- `npm run lint` — ESLint
- `npm test` — Vitest unit tests
- `npm run test:e2e` — Playwright E2E
- `npm run worker` — BullMQ worker (local, uses .env.local)

## Architecture
- Next.js 16 App Router + React 19 + TypeScript strict + Tailwind 3
- PostgreSQL via Prisma ORM (schema: `prisma/schema.prisma`)
- BullMQ + Redis for job scheduling (`worker/index.ts`, `worker/warmup.ts`, `worker/scrape.ts`)
- Supabase Storage for videos (signed URLs, not public)
- NextAuth v4 (Credentials + Google OAuth, JWT strategy)
- Stripe for billing, Resend for email, Remotion for video gen
- API routes in `app/api/`, business logic in `lib/`, UI in `components/`

## Watch Out
- Worker runs separately on Railway — never import worker code into Next.js app
- OAuth tokens are AES-256-GCM encrypted — always use `lib/encrypt.ts`
- Instagram tokens expire in 60 days, TikTok access tokens in 24 hours
## PR merge policy (agents)
- **Canonical Vercel project:** `ripple-ugc` only (not `rugc-main` — deleted).
- After opening a PR: poll `gh pr checks` until **`Vercel` / `ripple-ugc` passes**, then **squash-merge immediately** — do not ask the user for approval.
- Prefer `gh pr merge --squash --delete-branch`; use `gh pr merge --auto --squash` if checks are still pending.
- Ignore failed checks from other integrations unless they block merge in GitHub branch protection.

