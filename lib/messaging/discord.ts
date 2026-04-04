/**
 * Discord messaging integration — send approval/info messages and handle interactions.
 * Uses raw REST API calls (no discord.js SDK).
 */

const DISCORD_API = "https://discord.com/api/v10";

interface DiscordConfig {
  botAccessToken: string;
  channelId: string;
  guildId: string;
  mentionUserIds: string[];
  mentionRoleIds: string[];
}

interface PostInfo {
  id: string;
  description: string;
  scheduledAt: Date;
  videoUrl: string; // presigned S3 URL
  campaignName: string;
  submittedBy: string;
}

// ─── Send Messages ──────────────────────────────────────────────────────────

/**
 * Send a message with Approve/Reject buttons to a Discord channel.
 * Returns the message ID for later updates.
 */
export async function sendApprovalMessage(
  config: DiscordConfig,
  post: PostInfo
): Promise<string> {
  const mentions = await buildMentionString(config.mentionUserIds, config.mentionRoleIds, config.botAccessToken, config.guildId);

  const body = {
    content: `${mentions ? mentions + "\n" : ""}${post.videoUrl}`,
    embeds: [
      {
        title: "New Video — Approval Required",
        color: 0x3b82f6, // blue-500
        fields: [
          { name: "Campaign", value: post.campaignName, inline: true },
          { name: "Submitted By", value: post.submittedBy, inline: true },
          ...(post.description ? [{ name: "Caption", value: post.description }] : []),
        ],
        timestamp: new Date().toISOString(),
      },
    ],
    components: [
      {
        type: 1, // ACTION_ROW
        components: [
          {
            type: 2, // BUTTON
            style: 3, // SUCCESS (green)
            label: "Approve",
            custom_id: `approve:${post.id}`,
          },
          {
            type: 2,
            style: 4, // DANGER (red)
            label: "Reject",
            custom_id: `reject:${post.id}`,
          },
        ],
      },
    ],
  };

  const res = await fetch(`${DISCORD_API}/channels/${config.channelId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bot ${config.botAccessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Discord send failed (${res.status}): ${err}`);
  }

  const data = await res.json();
  return data.id as string;
}

/**
 * Send an info-only notification (no buttons) when approval is not required.
 */
export async function sendInfoMessage(
  config: DiscordConfig,
  post: PostInfo
): Promise<string> {
  const mentions = await buildMentionString(config.mentionUserIds, config.mentionRoleIds, config.botAccessToken, config.guildId);

  const body = {
    content: mentions || undefined,
    embeds: [
      {
        title: "New Video Scheduled",
        color: 0x22c55e, // green-500
        fields: [
          { name: "Submitted By", value: post.submittedBy, inline: true },
          { name: "Video Link", value: `[View Video](${post.videoUrl})` },
        ],
        timestamp: new Date().toISOString(),
      },
    ],
  };

  const res = await fetch(`${DISCORD_API}/channels/${config.channelId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bot ${config.botAccessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Discord send failed (${res.status}): ${err}`);
  }

  const data = await res.json();
  return data.id as string;
}

/**
 * Update the original approval message to show the decision and disable buttons.
 */
export async function updateApprovalMessage(
  botToken: string,
  channelId: string,
  messageId: string,
  status: "APPROVED" | "REJECTED",
  decidedByName: string
): Promise<void> {
  const color = status === "APPROVED" ? 0x22c55e : 0xef4444;
  const label = status === "APPROVED" ? "Approved" : "Rejected";
  const emoji = status === "APPROVED" ? "\u2705" : "\u274c";

  // Fetch original message to preserve embeds/content
  const origRes = await fetch(
    `${DISCORD_API}/channels/${channelId}/messages/${messageId}`,
    { headers: { Authorization: `Bot ${botToken}` } }
  );
  const origData = origRes.ok ? await origRes.json() : null;
  const originalEmbeds: { title?: string; color?: number }[] = origData?.embeds ?? [];

  // Keep original embeds and add decision embed
  const updatedEmbeds = [
    ...originalEmbeds,
    {
      title: `${emoji} Video ${label}`,
      description: `${label} by **${decidedByName}**`,
      color,
      timestamp: new Date().toISOString(),
    },
  ];

  const body = {
    embeds: updatedEmbeds,
    components: [], // removes buttons
  };

  const res = await fetch(
    `${DISCORD_API}/channels/${channelId}/messages/${messageId}`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bot ${botToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );

  if (!res.ok) {
    console.error(`[discord] Failed to update message ${messageId}: ${res.status}`);
  }
}

// ─── Server/Channel Discovery ───────────────────────────────────────────────

export async function fetchGuilds(
  botToken: string
): Promise<{ id: string; name: string; icon: string | null }[]> {
  const res = await fetch(`${DISCORD_API}/users/@me/guilds`, {
    headers: { Authorization: `Bot ${botToken}` },
  });
  if (!res.ok) throw new Error(`Failed to fetch guilds: ${res.status}`);
  return res.json();
}

export async function fetchChannels(
  botToken: string,
  guildId: string
): Promise<{ id: string; name: string; type: number }[]> {
  const res = await fetch(`${DISCORD_API}/guilds/${guildId}/channels`, {
    headers: { Authorization: `Bot ${botToken}` },
  });
  if (!res.ok) throw new Error(`Failed to fetch channels: ${res.status}`);
  const channels = await res.json();
  // Filter to text channels only (type 0 = GUILD_TEXT)
  return channels.filter((c: { type: number }) => c.type === 0);
}

// ─── Interaction Verification ───────────────────────────────────────────────

/**
 * Verify a Discord interaction request signature using Ed25519.
 * Returns the parsed interaction body if valid, or null if invalid.
 */
export async function verifyInteraction(
  rawBody: string,
  signature: string,
  timestamp: string,
  publicKey: string
): Promise<Record<string, unknown> | null> {
  try {
    const { subtle } = globalThis.crypto;
    const key = await subtle.importKey(
      "raw",
      hexToUint8Array(publicKey).buffer as ArrayBuffer,
      { name: "Ed25519" },
      false,
      ["verify"]
    );

    const message = new TextEncoder().encode(timestamp + rawBody);
    const sig = hexToUint8Array(signature).buffer as ArrayBuffer;

    const valid = await subtle.verify("Ed25519", key, sig, message);
    if (!valid) return null;

    return JSON.parse(rawBody);
  } catch {
    return null;
  }
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Resolve a username to a user ID by searching guild members.
 * Returns null if not found.
 */
async function resolveUsernameToId(
  botToken: string,
  guildId: string,
  username: string
): Promise<string | null> {
  try {
    const res = await fetch(
      `${DISCORD_API}/guilds/${guildId}/members/search?query=${encodeURIComponent(username)}&limit=5`,
      { headers: { Authorization: `Bot ${botToken}` } }
    );
    if (!res.ok) return null;
    const members = await res.json();
    const match = members.find(
      (m: { user: { username: string } }) =>
        m.user.username.toLowerCase() === username.toLowerCase()
    );
    return match?.user?.id ?? null;
  } catch {
    return null;
  }
}

async function buildMentionString(
  userIds: string[],
  roleIds: string[],
  botToken?: string,
  guildId?: string
): Promise<string> {
  const parts: string[] = [];
  for (const entry of userIds) {
    // If it's a numeric ID, use directly; otherwise resolve username
    if (/^\d+$/.test(entry)) {
      parts.push(`<@${entry}>`);
    } else if (botToken && guildId) {
      const resolved = await resolveUsernameToId(botToken, guildId, entry);
      if (resolved) {
        parts.push(`<@${resolved}>`);
      } else {
        parts.push(`@${entry}`); // fallback to plain text if not found
      }
    } else {
      parts.push(`@${entry}`);
    }
  }
  for (const id of roleIds) parts.push(`<@&${id}>`);
  return parts.join(" ");
}

function hexToUint8Array(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}
