/** Quote only the rows the next press sends, using rates returned by the server. */
export function batchPostingCredits(args: {
  rows: readonly { ref: string; campaignId: string | null | undefined }[];
  campaigns: readonly { id: string; fulfilment?: string | null }[];
  platformCount: number;
  unitCredits: number | null;
  only?: readonly string[];
}): { boostedRows: number; normalRows: number; credits: number | null } {
  const rows = args.only ? args.rows.filter(row => args.only!.includes(row.ref)) : args.rows;
  const boosted = new Set(args.campaigns.filter(c => c.fulfilment === "BOOSTED").map(c => c.id));
  const boostedRows = rows.filter(row => row.campaignId && boosted.has(row.campaignId)).length;
  return {
    boostedRows,
    normalRows: rows.length - boostedRows,
    credits: boostedRows === 0 ? 0 : args.unitCredits === null ? null : boostedRows * Math.max(0, args.platformCount) * args.unitCredits,
  };
}
