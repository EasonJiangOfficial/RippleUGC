import { Suspense } from "react";
import { PortfolioEditView } from "@/components/portfolio/PortfolioEditView";

/**
 * Portfolio edit page. Reached from the status page's "Edit portfolio" button;
 * authorized solely by the `token` query param (a MANAGE magic link). `id`
 * identifies which portfolio's brief to load. Lets a creator go back and
 * change anything, then Save & Regenerate.
 */
export default async function EditPortfolioPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; id?: string }>;
}) {
  const { token, id } = await searchParams;
  return (
    <Suspense fallback={null}>
      <PortfolioEditView id={id ?? null} token={token ?? null} />
    </Suspense>
  );
}
