# V2 plan-gating rulings — owner, 2026-08-26

How plan-gated features resolve when V2's semantics disagree with production's.

⚠️ **The real V2 branch is `feat/ripple-v2-hyper-credits`**, NOT
`design/v2-visual-language` (which is only the visual-language work). Boosted
campaigns, credits and the plan model all live on the former. Searching the
latter and concluding a feature "does not exist" is a mistake already made once.

---

## 1. Portfolio — every plan

**Already true on production; nothing to do.** `lib/portfolio/entitlement.ts`
returns unconditional `true`, `PLAN_FEATURES` shows "Included free" on free/pro/max,
the $50 checkout route is deleted, and a guard test asserts `true` for every tier.

If the V2 branch reintroduces a portfolio gate during the merge, **production wins**.

## 2. Boosted campaigns — auto warmup + posting

Not a gate on editing. A **fulfilment tier on the campaign itself**, chosen at
creation: NORMAL or BOOSTED (`CampaignTier` enum, `boostedAt DateTime?`).

| | NORMAL | BOOSTED |
|---|---|---|
| How posts go out | API rail (Post-for-Me) | Partner phone farm: accounts warmed up and posted by hand |
| Cost to Ripple | **$0** | **$25 / month, every month it exists** |
| Availability | **Unlimited on every plan** | PRO includes **1**, MAX includes **3** |
| Extra ones | n/a | **50 credits / month** each in V2 |

Rules that already exist in `lib/plan/boosted-campaigns.ts`:
- Inclusion is **first come, first free** — earliest `boostedAt` wins, ties by id.
  Ordering by `createdAt` would let a newly-boosted OLD campaign jump the queue.
- All existing campaigns default to NORMAL; the migration writes no rows.
  Boosting is only ever an explicit, purchased act.
- Un-boosting refunds nothing.
- A booked meeting is required for **each** new boosted campaign.
- ⚠️ The partner (Swello) is deliberately absent from the domain model — no enum
  value, column, type or route names them. Copy may say "warmed up and posted";
  it must never say the vendor.
- ⚠️ This is NOT the old in-app warmup (`warmupsPerDay`, `EngagementSession`,
  `WarmupTask`, `lib/va/*`) — that is a different, retiring product.

## 3. Auto-editing — PRO and MAX generally, and ANY plan with an assigned editor

Owner, 2026-08-26: *"auto editing should be availabe in general for pro and max"*
and *"assigned editor should allow the user to use that assigend editor
regardless of plan"*.

```
canUseEditing = hasAssignedEditor OR plan in {PRO, MAX}
```

**Auto-editing is NOT tied to boosted campaigns.** An earlier reading of this
conversation tied the two together; that was wrong. Boosted governs warmup and
posting. Editing is its own axis.

⚠️ **This overrides a standing instruction in production code.**
`lib/editor/editing-access.ts` is currently:

```ts
export function canUseEditing(_plan, hasAssignedEditor) { return hasAssignedEditor; }
```

with a docblock stating *"A PRO or MAX creator with NO assigned editor is now
REFUSED server-side... Do not 'fix' the plan branch back: its absence is the
newer instruction, not an oversight."* That instruction is **superseded**. When
the plan branch returns, rewrite that docblock — do not leave code contradicting
its own comment.

The client's `canSeeAutoEditingUi` must move with it, so the UI can never offer
what the server refuses.

---

## Open questions for the owner

1. **How do EXTRA boosted campaigns get charged on production?** V2 prices them
   at 50 credits/month, but credits are forbidden on main and the whole credits
   rail was deleted during the port. Options: a Stripe add-on, a hard cap at the
   included number, or credits come back for this one purpose.
2. **Plan names.** V2 uses **LITE**; production uses **FREE**. Which survives the
   merge?
3. **Does the booked-meeting gate per boosted campaign carry to production?**

---

## 4. The editor system — owner ruling, 2026-08-26

**ONE editor system, built on V2's payout-centric model.** Verbatim: *"v3 payout
centric editor model does survive, it should be 1 editor system, the one where
editors can join the platform and make money editing creators videos but also if
an organization has an editor creators can be assigned and should be able to
work"*, and *"for org editors obviously theres no payment of credits"*, and
*"that data needs to survive, v2s tables shouldnt conflict with production"*.

### The resolution: the schema is a UNION, not a replacement

Production's editor tables and V2's editor tables are **not rivals** — they are
two layers of one system, and both survive with their data intact:

| Layer | Tables | Used by |
|---|---|---|
| **The work pipeline** — clips in, finished cut out | `PostEditAsset`, `PostEditDelivery`, `EditorEscalation` (production, LIVE DATA) | BOTH paths |
| **The money layer** — earning, withdrawing, tax | `EditorEarning`, `EditorPayoutAccount`, `EditorWithdrawalRequest`, `EditorTaxForm` (V2) | Marketplace path ONLY |

So the merge is **additive at the schema level**. Production's tables keep their
live rows; V2's tables arrive empty and fill going forward. **No data migration
is required**, which is what makes this a merge rather than a rewrite.

### Two paths into the one system

1. **Marketplace path** — an editor joins Ripple and earns money editing for
   creators. Ripple brokers the work, so **credits are charged** and the money
   layer applies.
2. **Org path** — an organisation assigns its own editor to its creators. The org
   already pays that editor directly, so **NO credits are charged** and the money
   layer is skipped entirely. The work pipeline is identical.

⚠️ The org path must keep working through the cutover on its existing live data.
It is not a legacy flow to be migrated away; it is a first-class mode.

### What this means at merge time
- Take BOTH sets of models in `prisma/schema.prisma`. Neither side's editor
  tables are deleted.
- V2's editing UX and payout surfaces win where they overlap production's.
- The credit charge is conditional on the path, never unconditional. A creator
  working with an org-assigned editor must never be quoted or charged credits.
