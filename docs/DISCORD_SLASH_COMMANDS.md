# Discord slash commands — `/remind` and `/note`

Owner runbook. Everything below is a **human step**: nothing in the running app
registers commands or calls Discord's REST API for this feature.

---

## 🔴 "`/remind` and `/note` don't show up when I type them"

**They have never been registered.** Discord only offers a slash command in the
picker if it has been PUT to the application-commands API, and this repo
deliberately never does that from the app (a bulk overwrite of a live surface is
not something a deploy should be able to do). Building the handler did not
create the command; **one command on your machine does:**

```bash
DISCORD_GUILD_ID=<your server id> npx dotenv -e .env.local -- \
  npx tsx scripts/register-discord-commands.ts --execute
```

Guild-scoped, so it appears **the instant that command returns** — sign out of
nothing, restart nothing. Full detail and the global form in **step 4** below.

`.env.local` already has `DISCORD_CLIENT_ID` and `DISCORD_BOT_TOKEN`. The only
value you must supply is `DISCORD_GUILD_ID` — Discord → right-click your server →
*Copy Server ID* (Developer Mode on).

Run it with **no flags first** (`npx tsx scripts/register-discord-commands.ts`)
— that is a dry run and prints the exact payload and URL without calling Discord.

**Two things will still be wrong after registration**, and neither of them stops
the command *appearing* — they make it refuse when used. Fix both before you
declare this working:

1. **`DISCORD_STAFF_ROLE_IDS` is not set anywhere.** The feature fails closed
   without it (see below), so every unlinked caller is refused.
2. **The three migrations in step 6 are written but not applied.** `/note` writes
   `ProgressLogEntry.visibility`, which does not exist in the database yet.

---

## What the commands do

```
/remind  when:<today | friday | 3d | 2026-08-14>  what:<free text>  [creator:<...>]
/note    text:<free text>                                           [creator:<...>]
```

`creator:` is **optional**. In a Discord channel mapped to one creator it is
inferred, so in a student's own channel you just type what you want to say. An
explicit `creator:` **always wins** — you are often in one student's channel
talking about another.

Both work identically for a **brand** org and a **community** org — the same
command, the same picker, the same roster rules. There is no brand-only or
community-only variant.

| | where it is written | who can see it |
|---|---|---|
| `/remind` | `CreatorReminder` (the same table the dashboard "Reminders due" block reads) | **you and your whole team** on that org's dashboard, with a **Complete** button. **Not the creator.** |
| `/note` | `ProgressLogEntry`, `authorRole = LEADER`, **`visibility = PRIVATE`** | you and your team on the website. **Not the creator.** |

> **Changed 2026-08-09.** `/remind` used to be visible only to the person who
> set it. The owner reversed that: *"it should just set the reminder on the
> creator, whoever set it doesnt matter because it's a team member on the
> community dashboard or brand dashboard it should just show the reminder to
> whoever is logged in"*, and *"the reminder should have a complete button"*.
> Every reminder now appears for every team member on that org, labelled **set
> by <name>**, and anyone on the team can Complete or Snooze it. Cross-org
> isolation is unchanged: a manager holding a brand seat and a community seat
> never sees one workspace's reminders on the other's dashboard.

**`/note` is private** (owner, 2026-08-09: *"it should be private it only pushes
to the website, students shouldnt be able to see"*). The entry is excluded from
`getProgressLogEntriesForMember`, which is the only read that puts progress-log
entries in front of the creator they are about. Note the promise is *staff-only*,
not *author-only*: any manager on that org sees it on the creator's timeline,
badged **Private**. The confirmation states this every time.

`/note` is deliberately **not** written to `BrandMembership.trackerNotes` even
though that column is also private. It is a single overwritable text field, so
appending to it from a chat command is a read-modify-write: two managers typing
at the same moment lose one of the two notes, silently and permanently.
`ProgressLogEntry` is append-only, so an INSERT can never lose a concurrent one.

The **web** composer on a creator's page still writes SHARED entries — that is
unchanged, and it now says so under the character counter. Only the Discord
command writes private ones.

---

## One-time setup

### 1. Environment variables (Vercel)

Already present for the existing Discord integration:

| var | used for |
|---|---|
| `DISCORD_PUBLIC_KEY` | Ed25519 signature verification on `/api/webhooks/discord` |
| `DISCORD_CLIENT_ID` (or `DISCORD_APP_ID`) | the OAuth `client_id` |
| `DISCORD_CLIENT_SECRET` | the OAuth code exchange |
| `DISCORD_BOT_TOKEN` | **the registration script only** — not read by the app for this feature |
| `NEXTAUTH_SECRET` | signs the account-link `state` token |
| `NEXT_PUBLIC_APP_URL` / `NEXTAUTH_URL` | builds the OAuth redirect URI |

#### 🔴 ONE NEW VARIABLE, AND THE COMMANDS DO NOT WORK IN A SERVER WITHOUT IT

| var | used for |
|---|---|
| `DISCORD_STAFF_ROLE_IDS` | **comma-separated Discord role ids that count as STAFF.** Required for anyone who has not linked a personal Ripple account. |

```
DISCORD_STAFF_ROLE_IDS=1122334455667788990,1122334455667788991
```

**Why it exists.** Since 2026-08-09 you no longer have to link your personal
Discord account before `/remind` and `/note` work: the org is derived from the
**server** you typed in (`guild_id` → `CampaignMessaging` → `Campaign.userId`).
But guild membership is **not** staff authority — the per-creator channels exist
precisely so *students* are in these servers, so "anyone who can type here" would
let one student write private notes about another. The Discord **role** you hold
in that server is what replaces the personal link, and this variable is the
allowlist.

**It fails closed.** If `DISCORD_STAFF_ROLE_IDS` is unset or empty, every
guild-authorised command is **refused** with a reply naming this variable.
It never falls back to "anyone in the guild", and it never silently falls back
to the personal-link flow.

**People who HAVE linked their account and hold OWNER/MANAGER on that org are
served regardless** — proven Ripple authority is stronger evidence than a server
role, so a real manager can never be locked out by this config.

**How to get a role id:** Discord → Server Settings → Roles → right-click the
role → *Copy Role ID* (Developer Mode must be on). Values that are not 17–20
digit snowflakes are ignored, so pasting a role *name* silently admits nobody —
paste ids only.

**Why an env var and not a per-brand column:** it is an authorisation control, so
it should not be editable through the app by the same population it gates; every
other Discord credential here is already env; and a column with no settings UI
would be empty in production, which (because it fails closed) would ship the
feature dead. Role ids are globally-unique snowflakes, so one flat list stays
correct across any number of servers — the cost is a redeploy to onboard a new
server. See `lib/discord/commands/guild-org.ts` for the full argument.

### 2. Register the OAuth redirect URI

In the Discord Developer Portal → your application → **OAuth2 → Redirects**, add:

```
https://www.rippleugc.com/api/oauth/discord/link/callback
```

It must match byte for byte. The app builds it through `appUrl()`, which strips
trailing slashes and falls back to the canonical production host — the same
helper (and the same past bug) as the existing bot-install redirect.

### 3. Confirm the Interactions endpoint

Discord Developer Portal → **General Information → Interactions Endpoint URL**:

```
https://www.rippleugc.com/api/webhooks/discord
```

This is **already live** for the approve/reject buttons. Slash commands are a
new interaction *type* on the same URL — there is nothing to change here.

### 4. Register the commands ← **this is the step that makes them appear**

`scripts/register-discord-commands.ts` is **dry-run by default**. It cannot send
anything to Discord without `--execute`, so the flagless invocation — the one you
type from memory, or an agent runs while exploring — is always safe.

| var | where to get it | in `.env.local`? |
|---|---|---|
| `DISCORD_CLIENT_ID` (or `DISCORD_APP_ID`) | Developer Portal → General Information → Application ID | ✅ already there |
| `DISCORD_BOT_TOKEN` | Developer Portal → Bot → Token | ✅ already there |
| `DISCORD_GUILD_ID` | right-click your server → *Copy Server ID* | ❌ **you must supply this** |

```bash
# 0. SEE what would be sent, and where. No flags = dry run. Calls nothing.
npx tsx scripts/register-discord-commands.ts

# 1. DO IT — instant, and the blast radius is one server. Do this one first.
DISCORD_GUILD_ID=<your server id> npx dotenv -e .env.local -- \
  npx tsx scripts/register-discord-commands.ts --execute

# 2. Once it behaves, publish everywhere. Up to ~1 hour to propagate.
npx dotenv -e .env.local -- \
  npx tsx scripts/register-discord-commands.ts --execute --global --yes
```

`npx dotenv -e .env.local --` is only there to load the two credentials that are
already in that file; export them by hand instead if you prefer. The script
**names every missing variable in one go** rather than failing on the first.

**Guild first, global second, always.** A guild command appears the instant the
PUT returns, so a mistake is visible in seconds instead of an hour, and it is
confined to one server. `--global` additionally requires `--yes` because it
replaces the command set for *every* server the bot is in.

The `PUT` is a **bulk overwrite**: it replaces the whole command set for that
scope. `lib/discord/commands/definitions.ts` is therefore always the complete
surface, and a test asserts every registered command is one the dispatcher
actually answers.

**If it still does not appear after a successful `--execute`,** the cause is one
of exactly three things, in likelihood order:

1. **The bot was invited without the `applications.commands` scope.** The `bot`
   scope alone lets it post messages but grants it no command surface in that
   server. Re-invite with **both** `bot` and `applications.commands` — same bot,
   nobody gets kicked, no data is lost.
2. **Wrong application id.** The token and the id must belong to the *same*
   application, or you register commands onto an app that is not in your server.
   `DISCORD_CLIENT_ID` here must be the Application ID, not the bot's user id.
3. **Wrong guild id** — you registered to a server you are not looking at.
   Registration succeeds; the commands are simply somewhere else.

### 5. Map channels to creators (optional, but it is the good bit)

Channel inference reads the **existing** per-creator approval routing
(`CreatorApprovalChannel`) — the mapping a brand already sets up so approval
messages land in each creator's own channel. Nothing new to configure: if that
mapping exists, `/note text:…` in a creator's channel already knows who it is
about.

Two honest limits:

- **Brand-only.** That mapping hangs off a campaign messaging connection, which
  community orgs do not have. In a community, `creator:` stays required.
- **Not guaranteed 1:1.** The table's unique key is (connection, creator), not
  channel — so a channel mapped to two creators is possible. The bot reports
  that as ambiguous and writes nothing rather than guessing.

### 6. Apply the migrations

Three, all **written, not applied**:

- `20260809140000_discord_user_link/` — two nullable columns on `User`
  (`discordUserId` UNIQUE, `discordLinkedAt`).
- `20260809160000_private_notes_and_channel_lookup/` —
  `ProgressLogEntry.visibility` (NOT NULL, **DEFAULT `SHARED`**, no backfill) and
  an index on `CreatorApprovalChannel.channelId` for the reverse lookup.
- `20260809180000_campaign_messaging_guild_lookup/` — a single
  `CREATE INDEX` on `CampaignMessaging(guildId)`. Adds no column and changes no
  data. Without it the new `guild_id → org` lookup is a sequential scan on every
  command and every autocomplete keystroke, inside Discord's 3-second budget.

The `SHARED` default is doing two jobs: every existing row keeps meaning exactly
what it means today (a backfill to PRIVATE would retroactively hide history
students can already read), and both web composers keep inserting SHARED without
any code change, so the web product is byte-identical.

---

## Who is allowed to run a command

Two independent routes. They are tried in this order, and the second one is the
one that needed the new safeguard.

**A. In a server that is connected to a Ripple org** (there is a
`CampaignMessaging` row with that `guild_id`):

1. If your Discord account **is linked** and you hold OWNER/MANAGER on that org →
   allowed, and the write is signed with **your** name.
2. Otherwise you must hold a role listed in **`DISCORD_STAFF_ROLE_IDS`** →
   allowed, and the write is attributed to the **org account** ("Recorded as
   **Acme**"), with the link URL offered so you can put your own name on future
   ones.
3. Neither → refused, ephemerally, and **nothing is written**. If the variable is
   unset, everyone in route 2 is refused and the reply says so.

Either way you act **for that server's org only** — even if you manage several.
The server is what vouched for you, so the server is what bounds you.

**B. In a DM, or a server we do not recognise** → there is no guild to derive an
org from, so the personal link is still required, exactly as before.

### Linking your Discord account (optional now, still worth doing)

Linking is what puts **your name** on a reminder or a note instead of the brand's.
It is also the only way to use the commands in a DM.

1. Run any command in a DM. If you are not linked, you get a private reply with a
   link.
2. Open it while signed in to Ripple, approve the `identify` scope.
3. Run the command again.

The consent screen asks for `identify` only — your Discord id, username and
avatar. We keep **only the id**. No Discord token is ever stored: the OAuth
access token is used once, inside the callback, to read `GET /users/@me`, and
thrown away.

You can also go straight to `https://www.rippleugc.com/api/oauth/discord/link`.

One Discord account can be linked to exactly one Ripple account (`discordUserId`
is UNIQUE). A second account trying to claim an already-linked Discord user is
refused, never silently stolen.

---

## What happens when things go wrong

Every reply is **ephemeral** — only you see it, never the channel.

| situation | what you get |
|---|---|
| **`DISCORD_STAFF_ROLE_IDS` not configured** | a refusal naming the variable. **Nothing is written.** It never degrades to "anyone in this server" |
| **in a connected server without a staff role** (e.g. a student) | *"You don't have a staff role in this server, so I haven't saved anything"* — the roster is not even consulted, and the `creator:` dropdown stays empty too |
| Discord account not linked, **in a DM or an unrecognised server** | the link URL and an explanation. Never a silent failure, never a guess at who you are |
| linked, but you own/manage no org, in a DM | *"…isn't an owner or manager of any brand or community"* |
| creator name matches nobody | *"No one on your roster matches `x`, so I haven't saved anything"* |
| creator name matches several | the list of matches, and **nothing is saved** |
| no `creator:` and the channel maps to nobody | *"This channel isn't linked to anyone on your roster"* — **nothing is saved** |
| no `creator:` and the channel maps to several | the list, and **nothing is saved** |
| unreadable `when:` | the accepted formats. It never silently defaults to today |
| 100 open reminders for that person | told to clear some first |

---

## Design notes worth knowing

**Autocomplete, not string matching.** The `creator:` option is autocompleted
against *your own* roster. The value that reaches the server is an opaque
`<orgId>:<creatorId>` pair, so there is nothing to guess — and if you manage two
orgs, picking the person picks the org in the same keystroke (no extra `org:`
option). Typing a name without picking still works; it just has to be
unambiguous.

**The SERVER says which org; it does not say you are staff.** The guild id
resolves the tenant (`CampaignMessaging.guildId` → `Campaign.userId`), and that
is *all* it does. Authority comes from either a linked Ripple seat or a
configured Discord staff role — never from the fact that you can type in the
server. Students are in these servers by design, so treating presence as
permission would let one student write private notes about another. The
`creator:` autocomplete is gated by the **same** check as the write, because the
dropdown leaks member names.

**Unlinked writes are attributed to the org account, and say so.** `/note`'s
`authorUserId` and `/remind`'s `createdByUserId` are foreign keys to `User`, so
they must be a real account. When the caller has no linked Ripple identity we
write the **org account's own user id** (`Campaign.userId` — the brand/community
account, which is a real `User` row) and the confirmation states it outright:
*"Recorded as **Acme** — your Discord account isn't linked…"*. A timeline entry
silently signed by the brand when a human typed it would be a timeline that lies
about who said what.

**The channel is a hint, never a permission.** Standing in a channel is not
proof you manage the creator it is about — anyone Discord lets in can type
there. So the channel only supplies a *candidate*: the lookup is scoped to the
orgs you currently have OWNER/MANAGER authority on, and the candidate is then
re-checked against a real roster membership. A manager from another org standing
in that exact channel resolves nothing at all. The confirmation always names the
creator it landed on and says when it came from the channel — a silent inference
is how a private note ends up on the wrong student.

**Authorisation is re-derived on every single call.** Knowing which Ripple user
you are says nothing about which orgs you may write to. `BrandTeamMember` is
re-read on every command and every autocomplete keystroke, `OWNER`/`MANAGER`
only — staff seats (`EDITOR`, `HEAD_EDITOR`, `VA`) are never org authority. A
manager removed from a team yesterday resolves zero orgs today. Every creator
lookup is scoped `brandId IN (your own orgs)`, so a forged or stale id reaches
nothing.

**Replies are immediate, not deferred.** Discord kills an interaction that is
not answered in 3 seconds. The work is 3–4 indexed queries — the same shape as
the Approve button already live on this endpoint — so it answers directly rather
than sending "thinking…" and following up with a second call to Discord. If cold
starts ever push this over 3s, the fix is to return a type-5 deferral from
`handleDiscordCommand` and move the body into a follow-up.

**Relative dates resolve in UTC.** A Discord interaction carries no timezone, so
`today` / `tomorrow` / `friday` are computed against the server's UTC calendar
day. To make that visible rather than mysterious, **every confirmation echoes
the resolved absolute date** ("… on **2026-08-14**"), and an exact `YYYY-MM-DD`
is always accepted and never adjusted. A stored per-user timezone would remove
the caveat entirely; it plugs into the single `today` argument of
`parseWhenPhrase`.

---

## Known gaps

- **No settings-page UI for linking.** The link URL is delivered inside Discord,
  where you need it, and the callback redirects to `/settings?discord=<status>`.
  Nothing on `/settings` renders that status yet — the existing bot-install flow
  has the same gap (`/brand/settings?discord=connected`). A small "Discord
  account" card on `/settings` is the follow-up.
- **No `/unlink` command.** Re-running the link flow re-links; there is no
  in-product way to clear `discordUserId` yet.
- **`DISCORD_STAFF_ROLE_IDS` is global and needs a redeploy.** Onboarding a new
  server means adding its staff role id and redeploying. If per-brand
  self-service becomes worth it, add `CampaignMessaging.staffRoleIds String[]`
  and treat the env list as the global default — `staffRoleAllowlist()` in
  `lib/discord/commands/guild-org.ts` is the only function that changes.
- **A guild mapped to two different orgs resolves to neither.** Nothing in the
  schema forbids it, and guessing whose roster to write to is exactly the
  outcome that must never happen, so it falls back to the personal link.
- **The web composer cannot write a private note.** Only Discord's `/note` can.
  If you want a "private" toggle on the website's own composer, that is a small
  follow-up on the same column — say so.
- **Channel inference is brand-only**, because the underlying channel mapping is
  (see step 5). In a community org, `creator:` is required.
