import { notFound } from "next/navigation";
import PostDetailPage from "@/app/posts/[id]/page";
import { ToastProvider } from "@/lib/toast-context";

/** Actual post surface. Browser QA supplies synthetic, read-only API fixtures. */
export default function PostEditorContactHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <ToastProvider><PostDetailPage /></ToastProvider>;
}
