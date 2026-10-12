/**
 * /support Discord card, by audience. Creators and signed-out visitors never
 * get the public community invite; editors keep theirs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const session = vi.hoisted(() => ({ current: null as unknown }));
const seat = vi.hoisted(() => ({ editor: false }));
const user = vi.hoisted(() => ({ row: null as unknown }));

vi.mock("next-auth", () => ({ getServerSession: async () => session.current }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: async () => user.row },
    discordMemberProvision: { findFirst: async () => null },
  },
}));
vi.mock("@/lib/editor/auth", () => ({ userHoldsEditorSeat: async () => seat.editor }));
vi.mock("@/components/ui/PageHeader", () => ({
  PageHeader: ({ title }: { title: unknown }) => <header>{title as never}</header>,
}));
vi.mock("@/components/support/SupportFeedbackSection", () => ({
  SupportFeedbackSection: () => null,
}));

import SupportPage from "../page";
import { DISCORD_LINK_START_PATH } from "@/lib/discord/link-status";
import {
  DEFAULT_DISCORD_COMMUNITY_INVITE_URL,
  DEFAULT_DISCORD_EDITOR_INVITE_URL,
} from "@/lib/discord/community-config";

async function html() {
  return renderToStaticMarkup(await SupportPage());
}

beforeEach(() => {
  session.current = null;
  seat.editor = false;
  user.row = null;
});

describe("/support Discord card", () => {
  it("signed out: 'Sign in to join the Ripple Discord', no invite", async () => {
    const out = await html();
    expect(out).toContain("Sign in to join the Ripple Discord");
    expect(out).toContain('data-testid="support-discord-signin"');
    expect(out).not.toContain(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
  });

  it("signed-in creator, not linked: Connect Discord", async () => {
    session.current = { user: { id: "u1" } };
    user.row = { discordUserId: null };
    const out = await html();
    expect(out).toContain("Connect Discord");
    expect(out).toContain(`href="${DISCORD_LINK_START_PATH}"`);
    expect(out).not.toContain(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
  });

  it("signed-in creator, linked, no channel yet: reconnect, never the public invite", async () => {
    session.current = { user: { id: "u1" } };
    user.row = { discordUserId: "d1" };
    const out = await html();
    expect(out).toContain("Reconnect Discord");
    expect(out).not.toContain(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
  });

  it("editor, linked, no channel yet: still gets the editor invite", async () => {
    session.current = { user: { id: "e1" } };
    seat.editor = true;
    user.row = { discordUserId: "d1" };
    const out = await html();
    expect(out).toContain(DEFAULT_DISCORD_EDITOR_INVITE_URL);
    expect(out).not.toContain(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
  });
});
