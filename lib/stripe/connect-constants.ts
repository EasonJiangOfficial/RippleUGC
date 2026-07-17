/**
 * Leaf constants for the Stripe Connect payout lane.
 *
 * Kept in its own dependency-free module so app routes and light lib code (the
 * payment PATCH route, the account-sync handler) can import the sentinel without
 * pulling in the heavy `connect-payouts-worker` graph (Stripe SDK, queue).
 */

/**
 * The sentinel `Payment.provider` value that marks a Payment row as
 * Stripe-Connect-managed. While a row carries this provider the legacy
 * PayPal/Wise/manual-PATCH lanes must refuse to pay it (their atomic claims
 * require `provider IN (null, PAYPAL/WISE)`), so it can never be double-paid.
 */
export const CONNECT_PAYMENT_PROVIDER = "STRIPE_CONNECT";
