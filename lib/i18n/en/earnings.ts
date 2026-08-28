/**
 * ENGLISH — the `earnings` namespace: getting paid, and being staffed. Pay
 * history, the tax form, the payout destination, escalations, assignments.
 *
 * OWNED BY GROUP 3 of the editor-translation split. Files in this namespace:
 *   components/editor/EscalationInbox.tsx             (~36 strings)
 *   components/editor/EditorTaxFormCard.tsx           (~34)
 *   components/editor/EditorEarningsView.tsx          (~33)
 *   components/editor/EditorManager.tsx               (~27)
 *   components/editor/EditorPayoutDestinationCard.tsx (~13)
 *   components/editor/CreatorEditorRoster.tsx         (~7)
 *   components/editor/EditorEarningsCalendar.tsx      (~5)
 *   app/editor/assignments/page.tsx                   (~3)
 *   app/editor/overall/page.tsx                       (~1)
 *   app/editor/earnings/page.tsx                      (0)
 *
 * ⛔ DO NOT TRANSLATE CreatorEditorRoster.tsx OR EscalationInbox.tsx AT ALL.
 * Neither is an editor surface: the roster is mounted only from
 * components/settings/CreatorSettingsSections.tsx (a CREATOR reading English),
 * and the inbox has no production mount at all. See the phase-1 report.
 *
 * ⛔ NEVER TRANSLATE: Ripple, PayPal, Stripe, Discord, W-9, W-8BEN, currency
 * codes and amounts, any `data-testid` value, and any string asserted verbatim
 * by components/editor/__tests__/editor-earnings-view.component.test.tsx.
 *
 * Phase 2 fills this. A flat Record<string, string>.
 */
import type { Namespace } from "../catalogue";

export const earnings = {} satisfies Namespace;
