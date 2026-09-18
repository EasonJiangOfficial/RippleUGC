import { NextResponse } from "next/server";
import { z } from "zod";
import { Resend } from "resend";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { resolveFromAddress } from "@/lib/email/providers";
import { emailUnsubscribeBlock } from "@/lib/email/brand";
import { meterUsage } from "@/lib/usage/meter";
import { systemAttributionKey } from "@/lib/usage/attribution";

const contactSchema = z.object({
  name: z.string().min(1, "Name is required").max(200),
  email: z.string().email("Invalid email").max(254),
  company: z.string().max(200).optional(),
  message: z.string().min(1, "Message is required").max(5000),
});

// Lazy init — instantiating Resend at module load throws "Missing API key"
// when RESEND_API_KEY is absent (e.g. during `next build`), failing the build.
let _resend: Resend | null = null;
function getResend(): Resend {
  if (!_resend) _resend = new Resend(process.env.RESEND_API_KEY);
  return _resend;
}
const fromAddress = resolveFromAddress();

const SALES_EMAIL = process.env.CONTACT_EMAIL ?? "noreply@rippleugc.com";

export async function POST(req: Request) {
  const rl = await checkRateLimit(`contact:${getClientIp(req)}`, { maxRequests: 3, windowSec: 3600 });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many contact requests. Please try again later." }, { status: 429 });
  }

  try {
    const body = await req.json();
    const parsed = contactSchema.safeParse(body);
    if (!parsed.success) {
      const firstError = parsed.error.errors[0]?.message ?? "Invalid input";
      return NextResponse.json({ error: firstError }, { status: 400 });
    }
    const { name, email, company, message } = parsed.data;

    // occurredAt BEFORE the provider call (meter.ts month-boundary contract).
    const occurredAt = new Date();
    const sendResult = await getResend().emails.send({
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
          ${emailUnsubscribeBlock()}
        </div>
      `,
    });

    // Cost-dashboard metering — the public contact form has no session user, so
    // system:* attribution (design contract: never guess a user). Book ONLY a
    // real send: the Resend SDK resolves with `error` set instead of throwing on
    // an API-level failure, so a booked email must have no error. Awaited,
    // fail-open (meterUsage never throws into this handler).
    if (!sendResult?.error) {
      await meterUsage({
        attributionKey: systemAttributionKey("contact-email"),
        occurredAt,
        provider: "email",
        operation: "send",
        unit: "send",
        quantity: 1,
      });
    }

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
