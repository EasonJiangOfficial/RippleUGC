import { notFound } from "next/navigation";
import { BoostPurchaseProof } from "@/e2e/visual/harness-components/BoostPurchaseProof";
export default async function Page({ searchParams }: { searchParams: Promise<{ view?: string; state?: string }> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const { view, state } = await searchParams;
  return <BoostPurchaseProof view={view ?? "create"} state={state ?? "paid"} />;
}
