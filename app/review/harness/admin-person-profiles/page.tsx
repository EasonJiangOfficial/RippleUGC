import { notFound } from "next/navigation";
import { AdminPersonProfilesHarness } from "./AdminPersonProfilesHarness";

/** Development-only visual fixture for the real admin person sheet. */
export default async function Page({ searchParams }: { searchParams?: Promise<{ view?: string; state?: string; theme?: string; tab?: string }> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const params = await searchParams;
  return <AdminPersonProfilesHarness
    view={params?.view === "editor" ? "editor" : "creator"}
    state={params?.state === "empty" || params?.state === "error" ? params.state : "ready"}
    dark={params?.theme === "dark"}
    tab={params?.tab ?? null}
  />;
}
