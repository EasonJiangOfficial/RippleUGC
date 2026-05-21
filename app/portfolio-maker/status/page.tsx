import { Suspense } from "react";
import { StatusView } from "@/components/portfolio/StatusView";

/**
 * Portfolio status page. Authorized solely by the `token` query param from the
 * emailed magic link — no account, no session.
 */
export default async function StatusPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  return (
    <Suspense fallback={null}>
      <StatusView token={token ?? null} />
    </Suspense>
  );
}
