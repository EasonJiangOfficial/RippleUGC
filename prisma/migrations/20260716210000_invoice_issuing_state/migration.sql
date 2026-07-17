-- Invoice issuance state machine (billing seam) — see
-- app/api/admin/invoices/[id]/issue/route.ts.
--
-- Adds a transient ISSUING status and a per-attempt ownership token so the
-- issue() flow can freeze the PDF (render + S3 upload) OUTSIDE the DB tx while
-- still owning the row: DRAFT -> ISSUING (attempt token minted) -> render/upload
-- -> ISSUING -> ISSUED (s3Path written). Compensation is scoped to the exact
-- attempt token (collision-proof, unlike a same-millisecond issuedAt).
--
-- NOTE: this migration only ADDs the enum value; it deliberately writes NO rows
-- using 'ISSUING'. Postgres cannot use a newly added enum value in the same
-- transaction that adds it, so any data backfill must live in a later migration.
ALTER TABLE "Invoice" ADD COLUMN "issuanceAttemptId" TEXT;
ALTER TYPE "InvoiceStatus" ADD VALUE 'ISSUING';
