-- Portfolio "Claim": link an anonymously-created portfolio to a Ripple account.
-- userId is nullable (null = unclaimed). FK ON DELETE SET NULL so deleting a
-- user un-claims their portfolios rather than cascading the site away.

ALTER TABLE "Portfolio" ADD COLUMN "userId" TEXT;

CREATE INDEX "Portfolio_userId_idx" ON "Portfolio"("userId");

ALTER TABLE "Portfolio"
  ADD CONSTRAINT "Portfolio_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
