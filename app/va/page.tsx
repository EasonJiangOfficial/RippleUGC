import { redirect } from "next/navigation";

// TOMBSTONE (2026-08-08): this redirected to `/va/today`, the per-post warmup
// runsheet, which was deleted with the in-app warmup product.
export default function VaIndexPage() {
  redirect("/va/approvals");
}
