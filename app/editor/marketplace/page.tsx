import { EditorMarketplaceView } from "@/components/editor/EditorMarketplaceView";

/**
 * /editor/marketplace — the editor half of the Q12 editing marketplace.
 *
 * ═══ WHY A NEW ROUTE AND NOT AN EXTENSION OF /editor/queue ═════════════════
 * `/editor/queue` renders `EditorQueueView`, which serves the ULTRA `EditTask`
 * pool: tasks minted from PLANNER ROWS by a cron, delivered by dropping a file
 * into the creator's Drive READY folder, with no money anywhere near it (six
 * docblocks in that subsystem assert it is MONEY-FREE).
 *
 * The marketplace is a different subsystem end to end — a different entity
 * (`EditRequest`), a different provenance (an explicit, CHARGED creator
 * submission from a standalone page, per Q12.5), a different scope model (Q15's
 * global-vs-brand `EditorProfile` dimension rather than a single `brandId`), a
 * different delivery mechanism (a presigned upload, not Drive), and a lifecycle
 * with refund timers attached (Q14). The only thing the two share is the word
 * "claim".
 *
 * Merging them would mean one list where half the rows can be refunded out from
 * under the editor and half cannot, and where "deliver" means two different
 * physical actions — while leaving the ULTRA path's tested behaviour tangled
 * with a money-touching one. They are kept apart, and the nav shows both.
 *
 * Access is the /editor route-group guard in `app/editor/layout.tsx` (an
 * EDITOR/HEAD_EDITOR team seat). Marketplace ELIGIBILITY on top of that is Q15's
 * `EditorProfile` scope, enforced server-side by `editRequestScopeWhere` on
 * every read and every CAS — a seat alone reaches nothing here.
 */
export default function EditorMarketplacePage() {
  return <EditorMarketplaceView />;
}
