/** Non-Stripe markers for deliberate operator and dual-account MAX grants. */
export const ADMIN_OVERRIDE_SUBSCRIPTION_ID = "admin-override";
export const DUAL_ACCOUNT_SUBSCRIPTION_ID = "dual-account-max";

export function isExplicitPlanGrant(id: string | null | undefined): boolean {
  return id === ADMIN_OVERRIDE_SUBSCRIPTION_ID || id === DUAL_ACCOUNT_SUBSCRIPTION_ID;
}
