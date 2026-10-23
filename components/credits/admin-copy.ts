/**
 * The one spelling of "this costs an admin nothing". Its own module, with no
 * "use client" directive, so a SERVER component (`app/billing/BillingView.tsx`)
 * can import the string — a value exported from a client module reaches a
 * server component as a reference, not as text.
 */
export const INCLUDED_FOR_ADMINS = "Included for admins";
