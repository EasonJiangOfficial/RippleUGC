# Discord slash commands — `/remind` and `/note`

Owner runbook. Everything below is a **human step**: nothing in the running app
registers commands or calls Discord's REST API for this feature.

---

## What the commands do

```
/remind  creator:<pick from your roster>  when:<today | friday | 3d | 2026-08-14>  what:<free text>
/note    creator:<pick from your roster>  text:<free text>
```

Both work identically for a **brand** org and a **community** org — the same
command, the same picker, the same roster rules. There is no brand-only or
community-only variant.

| | where it is written | who can see it |
|---|---|---|
| `/remind` | `CreatorReminder` (the same table the dashboard "Reminders due" block reads) | **only you** — a reminder fires at whoever set it |
| `/note` | `ProgressLogEntry`, `authorRole = LEADER` (the creator's progress-log timeline) | you, your colleagues on that org, **and the creator** |

`/note` is deliberately **not** written to `BrandMembership.trackerNotes`. That
column is a single overwritable text field, so appending to it from a chat
command is a read-modify-write: two managers typing at the same moment lose one
of the two notes, silently and permanently. `ProgressLogEntry` is append-only,
so an INSERT can never lose a concurrent one. The trade-off is visibility, and
the confirmation message says so out loud every time
(*"It's on their timeline with your name, and they can see it."*).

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

No new secret is required.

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

### 4. Register the commands

```bash
# do this FIRST — instant, and the blast radius is one server
DISCORD_APP_ID=... DISCORD_BOT_TOKEN=... DISCORD_GUILD_ID=<your server id> \
  npx tsx scripts/register-discord-commands.ts

# once it behaves, publish everywhere (takes up to ~1 hour to propagate)
DISCORD_APP_ID=... DISCORD_BOT_TOKEN=... \
  npx tsx scripts/register-discord-commands.ts --global --yes
```

`--dry-run` prints the exact JSON payload and calls nothing.

The `PUT` is a **bulk overwrite**: it replaces the whole command set for that
scope. `lib/discord/commands/definitions.ts` is therefore always the complete
surface, and a test asserts every registered command is one the dispatcher
actually answers.

### 5. Apply the migration

`prisma/migrations/20260809140000_discord_user_link/` adds two nullable columns
to `User` (`discordUserId` UNIQUE, `discordLinkedAt`). It has been **written,
not applied**.

---

## Linking your Discord account (each person, once)

A slash command arrives carrying a Discord user id and **nothing else** — no
session, no cookie, no email. So the bot cannot know who you are until you tell
it, once:

1. Run any command. If you are not linked, you get a private reply with a link.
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
| Discord account not linked | the link URL and an explanation. Never a silent failure, never a guess at who you are |
| linked, but you own/manage no org | *"…isn't an owner or manager of any brand or community"* |
| creator name matches nobody | *"No one on your roster matches `x`, so I haven't saved anything"* |
| creator name matches several | the list of matches, and **nothing is saved** |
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
