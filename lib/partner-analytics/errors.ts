/**
 * Classified partner-scrape failures. CONFIG is operator-fixable (401/403)
 * and must never be mailed to a creator as a dead grant.
 *
 * Callers: client.ts, partner-analytics-refresh.ts, their tests.
 * No data files. User: "Never write 0 on miss." / CONFIG vs GRANT split.
 */
export class PartnerAnalyticsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PartnerAnalyticsError";
  }
}

export class PartnerAnalyticsConfigError extends PartnerAnalyticsError {
  constructor(message: string) {
    super(message);
    this.name = "PartnerAnalyticsConfigError";
  }
}

export class PartnerAnalyticsRateLimitError extends PartnerAnalyticsError {
  constructor(message: string) {
    super(message);
    this.name = "PartnerAnalyticsRateLimitError";
  }
}

export class PartnerAnalyticsTransientError extends PartnerAnalyticsError {
  constructor(message: string) {
    super(message);
    this.name = "PartnerAnalyticsTransientError";
  }
}

export class PartnerAnalyticsCircuitOpenError extends PartnerAnalyticsError {
  constructor(message: string) {
    super(message);
    this.name = "PartnerAnalyticsCircuitOpenError";
  }
}
