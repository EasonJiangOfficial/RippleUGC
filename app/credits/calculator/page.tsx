import { notFound, redirect } from "next/navigation";
import { isAdminAuthenticated } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

export default async function CreditCalculatorPage() {
  if (!(await isAdminAuthenticated())) notFound();
  redirect("/admin/credits/calculator");
}
