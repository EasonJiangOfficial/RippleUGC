/**
 * Metering coverage start date for the per-user cost dashboard.
 *
 * Owner decision (2026-07-17): "all usage logged going forward" — API/provider
 * usage numbers (openai/groq/apify) are `unavailable` for any month before
 * this date because no historical per-product usage source exists (see the
 * design doc's truth matrix). Bump this constant ONLY if the metering wiring
 * itself is later re-deployed after a gap — it marks when producer wiring
 * actually started writing UsageMonthly rows, not a marketing "launch date".
 */
export const USAGE_METERING_COVERAGE_STARTS_AT = "2026-07-17";
