/**
 * One-click unsubscribe from the daily video target emails (RFC 8058).
 *
 *   GET  /api/email/unsubscribe?t=…  a tiny page with one "Turn off" button.
 *        Changes nothing: mail scanners and link previews prefetch GETs.
 *   POST /api/email/unsubscribe?t=…  turns User.emailOnDailyTarget off. This is
 *        what the button submits and what Gmail / Yahoo send for the
 *        List-Unsubscribe-Post header (body "List-Unsubscribe=One-Click").
 *
 * No session: the signed, expiring token (lib/email/unsubscribe.ts) is the
 * authority, and all it can do is turn one email type off for the user it
 * names. That switch also stops the Ripple inbox nudges; turning it back on
 * is the "Daily video target reminders" checkbox in Settings.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyUnsubscribeToken } from "@/lib/email/unsubscribe";
import { emailSettingsEmailsUrl } from "@/lib/email/brand";

export const dynamic = "force-dynamic";

function page(body: string, status = 200): NextResponse {
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="robots" content="noindex,nofollow"><title>Email settings · Ripple</title></head>` +
    `<body style="margin:0;padding:0 16px;background:#f7f7f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111;">` +
    `<main style="max-width:420px;margin:72px auto;padding:32px 24px;background:#fff;border:1px solid #e4e4e7;border-radius:16px;text-align:center;">` +
    `${body}</main></body></html>`;
  return new NextResponse(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

const BUTTON =
  "display:inline-block;padding:12px 24px;border:0;border-radius:10px;background:#2563eb;color:#fff;font-weight:600;font-size:15px;cursor:pointer;text-decoration:none;";

function expired(): NextResponse {
  return page(
    `<h1 style="font-size:20px;margin:0 0 8px;">This link has expired</h1>` +
      `<p style="color:#52525b;margin:0 0 20px;">Turn these emails off in Settings.</p>` +
      `<a href="${emailSettingsEmailsUrl()}" style="${BUTTON}">Open Settings</a>`,
    400,
  );
}

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("t");
  if (!verifyUnsubscribeToken(token)) return expired();
  // Same URL, POSTed: the token stays in the query string, as RFC 8058 wants.
  const action = `/api/email/unsubscribe?t=${encodeURIComponent(token!)}`;
  return page(
    `<h1 style="font-size:20px;margin:0 0 8px;">Turn off daily video target reminders?</h1>` +
      `<p style="color:#52525b;margin:0 0 20px;">Stops the morning email and the 2 PM and 7 PM nudges, by email and on Ripple.</p>` +
      `<form method="post" action="${action}"><input type="hidden" name="List-Unsubscribe" value="One-Click">` +
      `<button type="submit" style="${BUTTON}">Turn off</button></form>`,
  );
}

export async function POST(req: NextRequest) {
  const verified = verifyUnsubscribeToken(req.nextUrl.searchParams.get("t"));
  if (!verified) return expired();
  await prisma.user.updateMany({
    where: { id: verified.userId },
    data: { emailOnDailyTarget: false },
  });
  return page(
    `<h1 style="font-size:20px;margin:0 0 8px;">Done</h1>` +
      `<p style="color:#52525b;margin:0 0 20px;">Daily video target reminders are off. Turn them back on in Settings.</p>` +
      `<a href="${emailSettingsEmailsUrl()}" style="${BUTTON}">Email settings</a>`,
  );
}
