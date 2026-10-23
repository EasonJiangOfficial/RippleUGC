import { getServerSession, type Session } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";
import { resolveServerLoginDestination } from "@/lib/auth/login-continuation";
import { safeLoginDestination } from "@/lib/auth/login-continuation-href";
import { RetryLoginCheck } from "./RetryLoginCheck";
export const dynamic = "force-dynamic";

export default async function LoginContinuationPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const params = await searchParams;
  const next = safeLoginDestination(typeof params.next === "string" ? params.next : null);
  let session: Session | null;
  try { session = await getServerSession(authOptions); }
  catch { return <RetryLoginCheck />; }
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (!userId) redirect(`/login?callbackUrl=${encodeURIComponent(next || "/posts/create")}`);
  let destination: string;
  try { destination = await resolveServerLoginDestination(userId, next); }
  catch { return <RetryLoginCheck />; }
  redirect(destination);
}
