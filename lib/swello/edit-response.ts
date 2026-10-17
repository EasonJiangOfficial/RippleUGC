/** Successful HTTP is not a receipt for a remote edit. */
export function isSwelloEditUnconfirmed(httpStatus: number, body: unknown): boolean {
  if (httpStatus === 202) return true;
  if (!body || typeof body !== "object" || !("swelloEdit" in body)) return false;
  const edit = body.swelloEdit as { status?: unknown; results?: unknown } | null;
  return httpStatus !== 200 || !edit || edit.status !== "RESULTS" || !Array.isArray(edit.results) ||
    edit.results.length === 0 || !edit.results.every(result =>
      result && typeof result === "object" && result.status === "RECEIPT_CONFIRMED");
}
export const SWELLO_EDIT_UNCONFIRMED = "The posting partner has not confirmed all changes yet. Check the post status before trying again.";
export const SWELLO_EDIT_LOCKED = "This post is locked by the posting partner. Contact support to change it.";
