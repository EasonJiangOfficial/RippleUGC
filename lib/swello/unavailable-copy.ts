/** Why a Boosted (partner) account cannot post yet. Null = some other check failed. */
export type SwelloLinkState = "not_linked" | "not_ready";

const SUPPORT = "message support in your private Discord channel";

export function boostedUnavailableCopy(state: SwelloLinkState | null | undefined): string {
  if (state === "not_linked") return `This account is not linked to Boosted posting yet. Please ${SUPPORT} so the team can finish the setup.`;
  if (state === "not_ready") return `The posting partner has not activated this account yet. Try again later, or ${SUPPORT}.`;
  return `Boosted posting is unavailable for this account right now. Refresh the page. If it stays unavailable, ${SUPPORT}.`;
}
