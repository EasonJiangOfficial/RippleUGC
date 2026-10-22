/**
 * Quote only the rows the next press sends, using rates returned by the server.
 *
 * ⛔ POSTING COSTS NO CREDITS SINCE 2026-10-21 (owner: *"disable the credits
 * system except for editing"* / *"boosted posting no longer exists"*). Every
 * row is a normal row and the posting quote is 0. Credits are charged only
 * when a video goes to the Ripple editor pool (4 per video, at hand-off), never
 * here. The argument shape is kept so the batch panel keeps compiling.
 */
export function batchPostingCredits(args: {
  rows: readonly { ref: string; campaignId: string | null | undefined }[];
  campaigns: readonly { id: string; fulfilment?: string | null }[];
  platformCount: number;
  unitCredits: number | null;
  only?: readonly string[];
}): { boostedRows: number; normalRows: number; credits: number | null } {
  const rows = args.only ? args.rows.filter(row => args.only!.includes(row.ref)) : args.rows;
  return { boostedRows: 0, normalRows: rows.length, credits: 0 };
}
