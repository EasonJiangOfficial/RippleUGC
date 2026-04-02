import { NextResponse } from "next/server";
import { Resend } from "resend";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const resend = new Resend(process.env.RESEND_API_KEY);
const fromAddress =
  process.env.RESEND_FROM ?? "RippleUGC <noreply@rippleugc.com>";

const SALES_EMAIL = process.env.CONTACT_EMAIL ?? "noreply@rippleugc.com";

export async function POST(req: Request) {
  const rl = await checkRateLimit(`contact:${getClientIp(req)}`, { maxRequests: 3, windowSec: 3600 });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many contact requests. Please try again later." }, { status: 429 });
  }

  try {
    const body = await req.json();
    const { name, email, company, message } = body as {
      name?: string;
      email?: string;
      company?: string;
      message?: string;
    };

    if (!name || !email || !message) {
      return NextResponse.json(
        { error: "Name, email, and message are required." },
        { status: 400 },
      );
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return NextResponse.json(
        { error: "Invalid email address." },
        { status: 400 },
      );
    }

    await resend.emails.send({
      from: fromAddress,
      to: SALES_EMAIL,
      replyTo: email,
      subject: `[RippleUGC Sales Inquiry] from ${name}${company ? ` (${company})` : ""}`,
      html: `
        <div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:32px;background:#09090b;color:#fff;border-radius:16px;">
          <h2 style="margin:0 0 16px;font-size:22px;">New Sales Inquiry</h2>
          <table style="width:100%;border-collapse:collapse;color:#d4d4d8;font-size:14px;">
            <tr><td style="padding:8px 0;color:#71717a;width:90px;">Name</td><td>${escapeHtml(name)}</td></tr>
            <tr><td style="padding:8px 0;color:#71717a;">Email</td><td>${escapeHtml(email)}</td></tr>
            ${company ? `<tr><td style="padding:8px 0;color:#71717a;">Company</td><td>${escapeHtml(company)}</td></tr>` : ""}
          </table>
          <div style="margin-top:20px;padding:16px;background:#18181b;border:1px solid #3f3f46;border-radius:12px;color:#e4e4e7;font-size:14px;white-space:pre-wrap;">${escapeHtml(message)}</div>
        </div>
      `,
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("Contact form error:", err);
    return NextResponse.json(
      { error: "Failed to send message. Please try again later." },
      { status: 500 },
    );
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
