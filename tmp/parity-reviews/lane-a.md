VERDICT: BLOCK

1. [BLOCKER] [BrandOverviewSection.tsx:738](</Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/parity-lane-a/app/brand/dashboard/BrandOverviewSection.tsx:738>) unconditionally exposes Payouts, Paid, and Pending values on the community dashboard—even synthesizing `$0` when absent. This violates the brand-only money rule. The former no-money guard was inverted at [BrandOverviewSection.test.tsx:423](</Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/parity-lane-a/app/brand/dashboard/__tests__/BrandOverviewSection.test.tsx:423>) to bless the leak; restore the brand-only conditional and community four-tile layout.

2. [SHOULD-FIX] [app/brand/dashboard/page.tsx:219](</Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/parity-lane-a/app/brand/dashboard/page.tsx:219>) adds another copy of the view-as POST/error/redirect/busy workflow already present on creator and community pages. Extract a shared hook/helper parameterized by endpoint to prevent parity drift.

TypeScript passes. Focused Vitest execution was blocked by the read-only sandbox denying its temporary-directory creation.
