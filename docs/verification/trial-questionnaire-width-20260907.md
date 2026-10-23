# Preserved landing work reconciliation and trial questionnaire width

Reviewed saved `057ac9394`, the unchanged old QA drafts, and deployed-main baseline `fd59bdb47`. No stash was applied and no old QA file was changed.

The prior landing follow-up is accounted for in PR #1615 (`3f3b3a7c5`): model-frame glass UV measurement, pre-attachment aspect measurement, downstream word-stack/ribbon load gate with unsupported-IntersectionObserver fallback, and the same-model `phone-model.png` still. Current LandingClient, StatementWaves, its test and the still asset match the saved delivery commit. Later Phone3D changes retain those corrections and add the separately delivered mobile/model-readiness fixes and seekability repair. The phone assets were not modified here.

The original ordinary Decide questionnaire remains full width and its existing regression remains present. The subsequently added trial-offer branch reintroduced the constrained parent around its EarningsFlow. This patch makes only that questionnaire full width, retaining the centered heading and completed trial actions. Trial eligibility, claims, plan choice, copy and questionnaire behavior are unchanged.

Verification: original regression failed; after the patch all 15 tests in the affected Decide cohort component suite passed. TypeScript completed with exit 0. The regression checks every flow ancestor for the previous width constraint and Escape back to centered actions.

A static local bundle rendered the actual page and EarningsFlow with synthetic plan status, router/auth stubs, and a bounded loader fixture (the app's managed global loader requires its app-shell manager). No production session or trial claim was used. The browser ran through the existing sealed QA wrapper. Opened before/after screenshots at 1440 and 390 pixels show the removed gutters. After layout measured x=0 and width equal to the viewport. Back/Next returned to the first question, all questions completed, and the centered trial actions appeared at both sizes without horizontal overflow. This is component/layout proof, not a production authentication or trial-grant test.

Private local visual evidence: `/private/tmp/ripple-trial-width-visual/` (before, after, completed PNGs and runner logs). Root owns independent review, combined gate and deployment. This document does not claim this final width correction is live.
