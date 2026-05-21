# Feature Plan Gating — Free vs Pro vs Admin

## Admin Features
- Unlimited everything (campaigns, uploads, refreshes)
- Set via admin panel only (no Stripe subscription needed)
- Stripe sync is skipped for ADMIN users

## Pro-Only Features
| Feature | Location | Gating Method |
|---------|----------|---------------|
| Auto Warmup | accounts page, campaigns page | Greyed out + "Pro" badge, toggle disabled |
| Engagement dashboard | `/engagement` | Whole page greyed out with upgrade prompt |
| Warmup recording | engagement page | Behind engagement page gate |
| Inspiration scraper | campaign page, post creation slideout | `pointer-events-none grayscale opacity-50/60` |
| Inspiration Creators page | `/inspiration` | Whole page greyed + upgrade CTA; all `/api/inspiration/*` routes use `requireProUser()` |
| Inspiration Ask (RAG chat) | `/inspiration` AskPanel | Behind `/inspiration` gate; `/api/inspiration/ask` uses `requireProUser()` |
| Inspiration semantic search | `/inspiration` | Behind page gate; `/api/inspiration/search` uses `requireProUser()` |
| Trending Now feed | `/inspiration` | Behind page gate; `/api/inspiration/trending` uses `requireProUser()` |
| Discord/Slack feedback | campaign page, post creation slideout | `pointer-events-none grayscale opacity-50/60`, toggle shows "(Pro)" |
| Google Drive auto-import | post create page | `pointer-events-none grayscale opacity-50` |
| Unlimited campaigns | API: `canCreateCampaign()` | Free = 1, Pro = 5 |
| Daily uploads | API: `canUploadVideo()` | Free = 3/day, Pro = 30/day |

## Trial (7 days)
- New users are created with `plan: "PRO"` + `trialEndsAt: now + 7 days`
- Full Pro access during trial — no credit card required
- After trial expires: `syncPlanFromStripe()` downgrades to FREE if no Stripe subscription
- Auto warmup disabled on all accounts on downgrade

## Free Features (after trial or no trial)
- Post scheduling
- Video upload (3/day limit)
- Account connections (Instagram/TikTok OAuth)
- Basic dashboard
- 1 campaign

## How to Gate
- Pages: wrap content in `{isPro ? <Content /> : <UpgradePrompt />}` or apply `opacity-50 pointer-events-none grayscale` with an upgrade button
- API routes: check `user.plan === "PRO" || user.plan === "ADMIN"` or use `canCreatePost()` / `canCreateCampaign()` helpers from `lib/plan.ts`
- Always show the feature exists (greyed out) so free users know what they're missing
- On downgrade (PRO → FREE): `autoWarmup` is disabled on all connected accounts via `syncPlanFromStripe()`

## Plan Check Pattern
```tsx
const [isPro, setIsPro] = useState(false);
useEffect(() => {
  fetch("/api/user/plan")
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => setIsPro(d?.isPro || d?.trial?.isTrialing || false))
    .catch(() => {});
}, []);
```
