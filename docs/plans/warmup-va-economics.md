# VA Account-Warmup — cost, pricing & margin model

Scenario (owner's parameters): **100 creators**, each working with **3 brands**, posting
**3 videos/brand/day** (= **9 videos/creator/day**), each video needing a **5-min warmup
before + 5-min after** (= **10 min/video**). VAs hired from Upwork-class markets
(Philippines / Pakistan — *not* Iran, see caveats), connecting via VPN to multiple
fresh accounts.

> Bottom line up front: at *per-video* human warmup this costs **~$180–250 / creator / month**
> (~$0.65–0.95 / video) — a **labor (services) cost that scales linearly with volume**, the
> opposite of software's ~$0 marginal cost. It **cannot** be bundled into a flat subscription.
> Price it as a **usage-based or per-account add-on at 50–65% gross margin**, and re-architect
> ops to **per-account-session** warmup (not per-video) to cut cost ~5×.

## 1. Workload math

| | |
|---|---|
| Videos / creator / day | 3 brands × 3 = **9** |
| Warmup min / video | 5 before + 5 after = **10** |
| Warmup min / creator / day | 9 × 10 = **90 min (1.5 hr)** |
| VA-hours / day (100 creators) | **150 hr/day** |
| VA-hours / month (×30) | **4,500 hr/mo** |
| Full-time VAs needed (~173 hr/mo) | **≈ 26–28 FTE** |
| Videos / creator / month | 9 × 30 = **270** |
| Total videos / month | **27,000** |

## 2. Labor cost (two hiring models)

| Model | Rate | Monthly labor |
|---|---|---|
| Hourly (Upwork, PH/PK, simple task) | $3–6/hr (base $4) | **$13.5k–27k** (base **$18k**) |
| Full-time salaried (PH/PK) | $350–550/mo per FTE (~$2–3/hr effective) | **~$12k** (27 FTE × ~$450) |

Full-time is meaningfully cheaper for steady daily volume; hourly is more flexible but ~50% pricier.

## 3. Overhead (often underestimated)

| Item | Monthly |
|---|---|
| Residential/mobile proxies (anti-ban; ~300 accounts @ $5–10) | $1,500–3,000 |
| Team leads / QA (1 per ~12 VAs; quality drifts without it) | $1,500–2,500 |
| Account creation/aging, SIMs, **ban-churn replacement** | $1,000–2,500 |
| Tools, payment/Upwork fees | $300–600 |

## 4. All-in monthly cost (100 creators)

| | FT-labor model | Hourly model |
|---|---|---|
| Labor | $12,150 | $18,000 |
| Proxies | $2,000 | $2,500 |
| Leads/QA | $2,000 | $2,000 |
| Accounts/churn | $1,500 | $2,000 |
| Tools/fees | $500 | $600 |
| **Total / month** | **~$18,150** | **~$25,100** |
| **Per creator / month** | **~$182** | **~$251** |
| **Per video** | **~$0.67** | **~$0.93** |

→ **All-in ≈ $180–250 / creator / mo, or ~$0.65–0.95 / video.**

## 5. Pricing structure (creator side) + margins

Because it's a real per-unit labor cost, bundling it into the base sub would erase margin.
Three viable structures (target **50–65% gross margin**):

| Option | Charge | Cost | Gross margin | Per creator / mo |
|---|---|---|---|---|
| **A. Per-video (usage)** | $2.25/video | ~$0.80 | **~64%** | rev $608 / profit ~$392 |
| **B. Per-account managed** | $129–149/account/mo | ~$60–85 | **~50–55%** | rev $387–447 (3 accts) |
| **C. Premium tier + cap** | $399/mo incl. ~200 posts, $2.50 overage | caps exposure | ~55–60% | rev $399+ |

**At scale (Option A, base):** 27,000 videos × $2.25 = **$60.7k/mo revenue**, ~$21.6k cost →
**~$39k/mo gross profit (~64%)** — but that means each creator pays **~$607/mo** just for warmup.

## 6. The hard truths & recommendations

1. **It can't go in the flat sub.** $180–250/creator/mo dwarfs a normal creator subscription.
   Warmup must be a **paid add-on priced above its delivery cost**.
2. **The cost driver is per-video human time** (90 min/creator/day). The single biggest lever:
   **warm per account-SESSION, not per video** — one 10–15 min session/account/day covers all
   that day's posts → ~5–9× fewer VA-hours → cost drops to **~$25–50/creator/mo**, which makes a
   $79–129/mo add-on both affordable *and* high-margin.
3. **Automated warmup** (RippleUGC already has engagement-bot infra) ≈ $0 marginal cost, but
   carries platform-ToS + ban risk. Human VAs are safer but linear-cost. Consider a hybrid:
   bot for low-risk warmup, humans for high-value accounts.
4. **Iran is impractical** — Upwork + most payment rails are sanctions-blocked. Use Philippines +
   Pakistan (also Bangladesh, Kenya, Vietnam).
5. **Ban/replacement churn is a real recurring cost** — VPN + many fresh accounts + repetitive
   behavior trips anti-spam. Budget continuous account replacement; it's not one-time.
6. **Pilot first** (5–10 creators, ~1 month) to measure the *actual* minutes/account and ban
   rate before committing to ~27 FTE.

**Recommendation:** sell warmup as a **per-account managed add-on (~$99–149/account/mo)** or
**usage-based ($2–2.50/post)**, NOT bundled; re-architect to **per-account-session** warmup to
cut cost ~5×; pilot before scaling.
