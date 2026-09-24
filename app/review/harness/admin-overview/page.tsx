import { notFound } from "next/navigation";
import { AdminOverviewHarness } from "./AdminOverviewHarness";

/** Local-only fixture. Never exposes admin data or actions in production. */
export default async function Page({ searchParams }: { searchParams?: Promise<Record<string, string | undefined>> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const params = await searchParams;
  return <AdminOverviewHarness state={params?.state ?? "ready"} dark={params?.theme === "dark"} view={params?.view ?? "stats"} restricted={params?.restricted === "true"} />;
}
