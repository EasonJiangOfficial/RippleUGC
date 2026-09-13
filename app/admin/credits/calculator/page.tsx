import { notFound } from "next/navigation";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { CreditCalculator } from "@/components/credits/CreditCalculator";

export const dynamic = "force-dynamic";

export default async function AdminCreditCalculatorPage() {
  if (!(await isAdminAuthenticated())) notFound();
  return <CreditCalculator />;
}
