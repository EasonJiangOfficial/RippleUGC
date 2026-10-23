import { notFound } from "next/navigation";

import { EditorOnboardingHarness } from "./EditorOnboardingHarness";

/**
 * Visual-verification harness for the EDITOR ONBOARDING ROADMAP.
 * Gated out of production. Fixture only. No network.
 *
 * ?case=fresh | discord-unmet | discord-indeterminate | discord-not-configured
 *      | paypal-missing | complete
 * ?theme=dark renders the dark palette SERVER-SIDE — a post-load
 * classList.add("dark") is reverted on boot, so a "dark" screenshot would lie.
 */
export default async function EditorOnboardingHarnessPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const params = await searchParams;
  const raw = params?.case;
  const only = Array.isArray(raw) ? raw[0] : raw;
  return (
    <EditorOnboardingHarness
      only={only}
      dark={(Array.isArray(params?.theme) ? params?.theme[0] : params?.theme) === "dark"}
    />
  );
}
