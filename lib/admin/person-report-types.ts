export type PersonReportPage<T> = {
  rows: T[];
  page: number;
  pageSize: 25;
  total: number;
  hasMore: boolean;
};

export type PersonReportUser = { id: string; name: string | null; email: string };

export type EditorJobRow = {
  id: string;
  source: "marketplace" | "org" | "legacy";
  status: string;
  title: string | null;
  creatorUserId: string | null;
  creatorName: string | null;
  orgId: string | null;
  at: string;
  earningCents: number | null;
  earningStatus: string | null;
};

export type EditorPersonReport = {
  view: "editor";
  user: PersonReportUser;
  totals: {
    jobsAll: number;
    marketplaceJobs: number;
    orgVideos: number;
    legacyJobs: number;
    earnedCents: number;
    recordedCents: number;
    providerPaidCents: number;
    failedSendCents: number;
    forfeitedCents: number;
    withdrawalRequestedCents: number;
    withdrawalSettledCents: number;
    withdrawalCancelledCents: number;
    outstandingCents: number;
    reservedCents: number;
    availableCents: number;
  };
  jobs: PersonReportPage<EditorJobRow>;
  withdrawals: PersonReportPage<{
    id: string; status: string; amountCents: number; requestedAt: string;
    settledAt: string | null; cancelledAt: string | null; payoutMethod: string;
    paypalEmailMasked: string;
  }>;
  /** Org rates are editable; no immutable delivery-time cash amount is stored. */
  orgPayNote: string;
};

export type CreatorPersonReport = {
  view: "creator";
  user: PersonReportUser;
  credits: {
    balanceCredits: number; derivedBalanceCredits: number; inSync: boolean;
    grossUsedCredits: number; refundedCredits: number; netUsedCredits: number;
    byPurpose: { purpose: string; grossUsedCredits: number; refundedCredits: number; netUsedCredits: number }[];
  };
  ledger: PersonReportPage<{
    id: string; type: string; action: string | null; amountCredits: number;
    balanceAfterCredits: number; refType: string | null; refId: string | null;
    createdAt: string;
  }>;
  boosted: { dealCount: number; activeAccountCount: number };
  deals: PersonReportPage<{
    id: string; name: string; fulfilment: string; archived: boolean;
    boostedAt: string | null; activeAccountCount: number;
  }>;
};
