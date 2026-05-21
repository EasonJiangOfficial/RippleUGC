-- Inspiration Creators v2 — async "Ask" RAG research queries.
--
-- The Claude Code CLI cannot run inside a Vercel serverless function, so the
-- Ask chat is async: POST /api/inspiration/ask does the pgvector retrieval,
-- creates a pending TrendAskQuery row, and enqueues a job. The Railway worker
-- (worker/inspiration-ask.ts) shells out to `claude -p` headlessly, writes the
-- grounded answer back, and flips status to "done"/"failed". The client polls
-- GET /api/inspiration/ask/[id] until it resolves.
--
-- All changes are additive — no backfill.

-- ─── TrendAskQuery ──────────────────────────────────────────────────────────
CREATE TABLE "TrendAskQuery" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "answer" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrendAskQuery_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TrendAskQuery_userId_createdAt_idx"
    ON "TrendAskQuery"("userId", "createdAt");
CREATE INDEX "TrendAskQuery_status_idx"
    ON "TrendAskQuery"("status");

ALTER TABLE "TrendAskQuery"
    ADD CONSTRAINT "TrendAskQuery_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
