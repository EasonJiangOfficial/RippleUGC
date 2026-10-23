import { notFound } from "next/navigation";
import HallOfFame from "@/components/landing/HallOfFame";

/** Real landing section, outside the authenticated harness's page gutters. */
export default function HallProofPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <main className="landing-theme" style={{
      "--landing-ink": "#111111",
      "--landing-gutter": "24px",
      "--landing-edge": "48px",
    } as React.CSSProperties}>
      <HallOfFame />
    </main>
  );
}
