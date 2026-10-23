import { EditorEarningsView } from "@/components/editor/EditorEarningsView";

/**
 * /editor/earnings — what an editor has earned, and where they ask to be paid.
 *
 * Owner, 2026-08-09: "dont make it automatically then just have it send a
 * notification to my email, have them input their paypal email though".
 *
 * ═══ WHY A SEPARATE PAGE AND NOT A CARD ON THE MARKETPLACE ═════════════════
 * The marketplace board is a WORK queue — claim, download, deliver — and its
 * whole design is about not distracting an editor mid-job. Money is a different
 * mode: it is checked occasionally, it needs a settings-shaped form (a PayPal
 * address), and it must carry copy about what withdrawing does and does NOT do.
 * Folding a payout form into the job board would put an irreversible-looking
 * button next to a list people scan quickly.
 *
 * Access is the /editor route-group guard (`app/editor/layout.tsx` — an
 * EDITOR/HEAD_EDITOR team seat). Every read and write underneath is scoped
 * server-side to `requireEditor()`'s SESSION user, so an editor sees and
 * changes only their own balance and their own destination.
 *
 * ⛔ NO MONEY MOVES FROM THIS PAGE. It talks to two routes that write a row and
 * enqueue an email. `lib/editor/payout.ts` is not reachable from here.
 */
export default function EditorEarningsPage() {
  return <EditorEarningsView />;
}
