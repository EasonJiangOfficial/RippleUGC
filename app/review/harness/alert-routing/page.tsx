import { notFound } from "next/navigation";
import { ToastProvider } from "@/lib/toast-context";
import { AlertRoutingMatrix } from "@/components/alerts/AlertRoutingMatrix";

/**
 * Visual-verification harness — the Alerts page "Auto-ping routing" card, REAL
 * component. It fetches fixed brand routes, so e2e/visual/capture.ts stubs
 * them; the `list-error` capture is Discord refusing the channel listing
 * (owner 2026-10-22: "It doesn't show the channel").
 */
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <ToastProvider>
      <div className="max-w-2xl">
        <AlertRoutingMatrix />
      </div>
    </ToastProvider>
  );
}
