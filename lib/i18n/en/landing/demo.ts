/**
 * ENGLISH — the `demo.*` block of the `landing` namespace: every word inside
 * the landing page's INTERACTIVE DEMO (`components/landing/InteractiveDemo.tsx`).
 *
 * ═══ WHAT THIS FILE IS ════════════════════════════════════════════════════
 * The demo is a fake browser window that cycles through eight product screens
 * — Dashboard, UGC Deals, Auto Poster, Calendar, Inspiration, Editing,
 * Analytics, Finances — plus the reel cards that fly behind it. It is the
 * single densest piece of copy on the marketing site, and it is the piece a
 * visitor from Lahore or Jakarta actually LOOKS at. A demo that stays English
 * while the rest of the page turns Hindi reads as a broken translation, not as
 * a screenshot.
 *
 * It is a FRAGMENT, not a namespace. `lib/i18n/en/landing/index.ts` spreads it
 * beside `landingPage` and `landingPricing`; a key defined twice across the
 * three is a TYPE error there, not a silent last-one-wins. Every key here is
 * under `demo.` for exactly that reason — the other two fragments own
 * `nav.*`, `hero.*`, `pricing.*` and the rest, and nothing here may reach
 * into them.
 *
 * ═══ WHAT IS DELIBERATELY *NOT* HERE ══════════════════════════════════════
 * Annotated `i18n-exempt` at the call site instead, because it is the same in
 * all five languages:
 *
 *   · Brand names — Instagram, TikTok, RippleUGC, and the IG / TT chips.
 *   · The domain `rippleugc.com` and the fake URL paths under it.
 *   · The demo persona "Eason" and the tier name "Pro Plan".
 *   · The simulated account handles (@brandstudio, @skincare.sarah, …).
 *   · Every simulated METRIC — "24.8K", "47", "1.2M", "2,840". Digits are
 *     digits. The `$` in front of one is NOT: see `demo.money` below.
 *
 * ═══ THE `$` RULE ═════════════════════════════════════════════════════════
 * ⛔ NEVER write `${value}` in JSX. `$2,840` typed as one text node renders as
 * `2,840$` for an Urdu reader — the bidi algorithm leaves a `$` next to an
 * Arabic-Number run as a neutral and hands it to the paragraph direction.
 * `translate()` wraps every INTERPOLATED value in FSI…PDI, which is what
 * pins the `$` to the correct side, so every money figure in the demo goes
 * through the ONE key `demo.money` with the bare figure as its token. The
 * reasoning in full is in lib/i18n/catalogue.ts.
 *
 * ═══ COUNTED PHRASES ══════════════════════════════════════════════════════
 * "38 published this week" is ONE key with a `{count}` token, never "38" glued
 * to a fragment. A translator handed the fragment cannot move the number, and
 * Hindi and Urdu both want it somewhere else.
 */
export const landingDemo = {
  // ── Chrome and shared vocabulary ───────────────────────────────────────
  "demo.chrome.logoAlt": "RippleUGC logo",
  /** EVERY money figure in the demo. See the `$` rule above. */
  "demo.money": "${amount}",
  "demo.range.7d": "7d",
  "demo.range.30d": "30d",
  "demo.range.90d": "90d",
  "demo.filter.all": "All",
  "demo.scheduledCount": "{count} scheduled",
  // Rendered lower-case on the activity feed and `capitalize`-d in the
  // calendar legend, so the stored form is the lower-case one.
  "demo.status.published": "published",
  "demo.status.scheduled": "scheduled",
  "demo.status.failed": "failed",
  /** The calendar's own pill, which is Title Case rather than lower-case. */
  "demo.status.scheduledBadge": "Scheduled",

  // ── Sidebar tabs. Mirrors the real creator nav. ────────────────────────
  "demo.tab.dashboard": "Dashboard",
  "demo.tab.deals": "UGC Deals",
  "demo.tab.planner": "Auto Poster",
  "demo.tab.calendar": "Calendar",
  "demo.tab.inspiration": "Inspiration",
  "demo.tab.editing": "Editing",
  "demo.tab.analytics": "Analytics",
  "demo.tab.finances": "Finances",

  // ── Weekday abbreviations, shared by the planner grid and the calendar ──
  "demo.day.mon": "Mon",
  "demo.day.tue": "Tue",
  "demo.day.wed": "Wed",
  "demo.day.thu": "Thu",
  "demo.day.fri": "Fri",
  "demo.day.sat": "Sat",
  "demo.day.sun": "Sun",

  // ── Simulated UGC-deal names, shared across four panels ────────────────
  "demo.dealName.summerSkincare": "Summer Skincare",
  "demo.dealName.morningRoutine": "Morning Routine",
  "demo.dealName.productReviews": "Product Reviews",
  "demo.dealName.dateNightLooks": "Date Night Looks",
  "demo.dealName.dateNight": "Date Night",

  // ── Simulated post titles, shared by the activity feed and Finances ────
  "demo.post.morningRoutineGrwm": "Morning routine GRWM #skincare",
  "demo.post.newSerumReview": "New serum review ✨",
  "demo.post.dateNightHaul": "Date night outfit haul",
  "demo.post.productComparison": "Product comparison video",

  // ── Dashboard ──────────────────────────────────────────────────────────
  /**
   * The name is a separately STYLED span (serif, italic, larger), so the call
   * site splits this template on the literal `{name}` rather than
   * interpolating it. That is why the token has to stay in the string: a
   * translator must be able to put the name before the greeting.
   */
  "demo.dashboard.greeting": "Good morning, {name}",
  "demo.dashboard.subtitle": "Here's your content performance overview.",
  "demo.dashboard.action.createPost": "Create Post",
  "demo.dashboard.action.createPost.sub": "Schedule new content",
  "demo.dashboard.action.deals": "UGC Deals",
  "demo.dashboard.action.deals.sub": "Manage UGC deals",
  "demo.dashboard.action.accounts": "Accounts",
  "demo.dashboard.action.accounts.sub": "Connect social accounts",
  "demo.dashboard.stat.posted": "Posted",
  "demo.dashboard.stat.scheduled": "Scheduled",
  "demo.dashboard.stat.thisWeek": "This Week",
  "demo.dashboard.stat.videos": "Videos",
  "demo.dashboard.stat.earnings": "Earnings",
  "demo.dashboard.stat.failed": "Failed",
  "demo.dashboard.viewsByDeal": "Views by UGC Deal",
  "demo.dashboard.engagement": "Engagement",
  "demo.dashboard.engagement.views": "Views",
  "demo.dashboard.engagement.likes": "Likes",
  "demo.dashboard.engagement.comments": "Comments",
  "demo.dashboard.engagement.earnings": "Earnings",
  "demo.dashboard.viewsByPlatform": "Views by Platform",
  "demo.dashboard.recentActivity": "Recent Activity",
  "demo.dashboard.time.hoursAgo": "{count}h ago",
  "demo.dashboard.time.tomorrowAt": "Tomorrow {time}",

  // ── UGC Deals ──────────────────────────────────────────────────────────
  "demo.deals.subtitle": "Track your posts and manage your UGC deals.",
  "demo.deals.new": "New UGC Deal",
  "demo.deals.used": "{used}/{limit} UGC deals used",
  "demo.deals.stat.totalVideos": "Total Videos",
  "demo.deals.stat.published": "Published",
  "demo.deals.postActivity": "Post Activity",
  "demo.deals.yours": "Your UGC Deals",

  // ── Inspiration ────────────────────────────────────────────────────────
  "demo.inspiration.subtitle":
    "Trending creators, formats, and an AI research agent for your niche.",
  "demo.inspiration.agent": "Research agent",
  // The quotation marks are part of the string: a language that quotes with
  // guillemets or low-9 quotes needs to be able to change them.
  "demo.inspiration.agentQuery": '"What\'s trending in skincare this week?"',
  "demo.inspiration.trendingFormats": "Trending formats",
  "demo.inspiration.format.grwm": "GRWM",
  "demo.inspiration.format.unboxing": "Unboxing",
  "demo.inspiration.format.dayInMyLife": "Day in my life",
  "demo.inspiration.format.productReview": "Product review",
  "demo.inspiration.popular": "Popular in your niche",
  "demo.inspiration.niche.skincare": "Skincare",
  "demo.inspiration.niche.beauty": "Beauty",
  "demo.inspiration.niche.fashion": "Fashion",

  // ── Auto Poster ────────────────────────────────────────────────────────
  "demo.planner.subtitle":
    "Plan your content calendar and schedule videos across platforms.",
  "demo.planner.videosToday": "Videos today",
  "demo.planner.performance": "Performance",
  "demo.planner.publishedThisWeek": "{count} published this week",
  "demo.planner.dealColumn": "UGC Deal",
  "demo.planner.done": "done",
  "demo.planner.sched": "sched",

  // ── Calendar ───────────────────────────────────────────────────────────
  "demo.calendar.subtitle": "View and manage your posting schedule.",
  "demo.calendar.view.month": "Month",
  "demo.calendar.view.week": "Week",
  "demo.calendar.view.day": "Day",
  // Month and year together, so a language that writes the year first can.
  "demo.calendar.monthLabel": "April 2026",
  "demo.calendar.upcoming": "Upcoming Posts",
  "demo.calendar.upcoming.one.date": "Apr 5, 9:00 AM",
  "demo.calendar.upcoming.one.desc": "Morning routine GRWM",
  "demo.calendar.upcoming.two.date": "Apr 5, 12:00 PM",
  "demo.calendar.upcoming.two.desc": "Serum review reel",
  "demo.calendar.upcoming.three.date": "Apr 7, 10:00 AM",

  // ── Editing ────────────────────────────────────────────────────────────
  "demo.editing.subtitle": "Send raw footage, get an edited post back.",
  "demo.editing.newRequest": "New Request",
  "demo.editing.stat.credits": "Credits",
  "demo.editing.stat.openRequests": "Open Requests",
  "demo.editing.stat.delivered": "Delivered",
  "demo.editing.yourRequests": "Your Requests",
  "demo.editing.request.one": "Summer Skincare: GRWM cut",
  "demo.editing.request.two": "Morning Routine: hook variants",
  "demo.editing.request.three": "Date Night: caption pass",
  // Rendered through `uppercase`, which is a no-op in Devanagari and Nastaliq
  // and correct in the three Latin locales, so the stored form is sentence case.
  "demo.editing.status.delivered": "Delivered",
  "demo.editing.status.inProgress": "In progress",
  "demo.editing.status.awaitingCredits": "Awaiting credits",

  // ── Finances ───────────────────────────────────────────────────────────
  "demo.finances.subtitle": "Track your earnings across UGC deals.",
  "demo.finances.refreshViews": "Refresh Views",
  "demo.finances.exportCsv": "Export CSV",
  "demo.finances.stat.totalEarned": "Total Earned",
  "demo.finances.stat.thisMonth": "This Month",
  "demo.finances.stat.avgPerVideo": "Avg per Video",
  "demo.finances.earningsOverTime": "Earnings Over Time",
  "demo.finances.filter.allDeals": "All UGC Deals",
  "demo.finances.filter.allTime": "All Time",
  "demo.finances.filter.mostRecent": "Most Recent",
  "demo.finances.recentEarnings": "Recent Earnings",

  // ── The reel cards flying behind the demo ──────────────────────────────
  "demo.reel.views": "{count} views",
  "demo.reel.morningRoutine": "Morning Routine",
  "demo.reel.grwmDateNight": "GRWM Date Night",
  "demo.reel.productReview": "Product Review",
  "demo.reel.dayInMyLife": "Day in My Life",
  "demo.reel.skincareHaul": "Skincare Haul",
  "demo.reel.studyWithMe": "Study With Me",
  "demo.reel.outfitInspo": "Outfit Inspo",
  "demo.reel.cookingHack": "Cooking Hack",
  "demo.reel.apartmentTour": "Apartment Tour",
  "demo.reel.getReady": "Get Ready",
  "demo.reel.workoutVlog": "Workout Vlog",
  "demo.reel.unboxing": "Unboxing",
  "demo.reel.dateNight": "Date Night",
  "demo.reel.haulVideo": "Haul Video",
  "demo.reel.roomTour": "Room Tour",
  "demo.reel.mealPrep": "Meal Prep",
} as const;
