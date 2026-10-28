import { notFound } from "next/navigation";
import { YouTubeAccountHealthStates } from "@/e2e/visual/harness-components/YouTubeAccountHealthStates";

export default function YouTubeAccountHealthHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <YouTubeAccountHealthStates />;
}
