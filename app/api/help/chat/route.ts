/**
 * POST /api/help/chat — AI help bot powered by Groq (see GROQ_CHAT_MODEL)
 *
 * Accepts { message: string, history: Array<{role, content}> }
 * Returns a streaming text response (SSE).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { HELP_SYSTEM_PROMPT } from "@/lib/help/system-prompt";
import { meterUsage } from "@/lib/usage/meter";
import { userAttributionKey, systemAttributionKey } from "@/lib/usage/attribution";
import { GROQ_CHAT_MODEL, classifyGroqFailure } from "@/lib/groq-models";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

/** ~4 chars/token rough estimate — used only when Groq omits a usage payload. */
function estimateTokens(chars: number): number {
  return Math.max(0, Math.ceil(chars / 4));
}

/**
 * Book a completed Groq help-chat call to the cost dashboard. User-initiated →
 * attribute to the session user (falls back to system:* only if the id is
 * somehow absent). Awaited, fail-open. Uses Groq's real token counts when the
 * include_usage payload arrived; otherwise a ~4-chars/token estimate flagged
 * estimatedQty so the UI labels it "Metered est." rather than exact.
 */
async function meterHelpChat(
  userId: string | null | undefined,
  occurredAt: Date,
  promptChars: number,
  outputChars: number,
  promptTokens: number | undefined,
  completionTokens: number | undefined,
): Promise<void> {
  const attributionKey = userId
    ? userAttributionKey(userId)
    : systemAttributionKey("help-chat-unattributed");
  await meterUsage({
    attributionKey,
    userId: userId ?? null,
    occurredAt,
    provider: "groq",
    operation: "chat",
    model: GROQ_CHAT_MODEL,
    unit: "input_token",
    quantity: promptTokens ?? estimateTokens(promptChars),
    estimatedQty: promptTokens === undefined,
  });
  // Output tokens can legitimately be 0 (empty completion) — still book it so
  // an input-only estimate isn't the whole picture.
  await meterUsage({
    attributionKey,
    userId: userId ?? null,
    occurredAt,
    provider: "groq",
    operation: "chat",
    model: GROQ_CHAT_MODEL,
    unit: "output_token",
    quantity: completionTokens ?? estimateTokens(outputChars),
    estimatedQty: completionTokens === undefined,
  });
}

const messageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1),
});

const bodySchema = z.object({
  message: z.string().min(1).max(1000),
  history: z.array(messageSchema).max(20).default([]),
});

export async function POST(req: NextRequest) {
  const { error: authError, userId } = await requireSession();
  if (authError) return authError;

  const rl = await checkRateLimit(`help-chat:${userId}`, {
    maxRequests: 20,
    windowSec: 3600,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Help chat rate limit reached. Try again later." },
      { status: 429 },
    );
  }

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "Help chat is not configured" },
      { status: 500 },
    );
  }

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch (err) {
    const message =
      err instanceof z.ZodError
        ? err.errors.map((e) => e.message).join(", ")
        : "Invalid request body";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const messages = [
    { role: "system" as const, content: HELP_SYSTEM_PROMPT },
    ...body.history,
    { role: "user" as const, content: body.message },
  ];

  try {
    // Capture BEFORE the provider call so a request straddling a month boundary
    // books to the month the work started in (meter.ts contract).
    const occurredAt = new Date();
    const groqResponse = await fetch(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: GROQ_CHAT_MODEL,
          messages,
          stream: true,
          // Ask Groq to emit a final usage-only chunk so we can meter EXACT
          // token counts; if it's absent we fall back to a char estimate below.
          stream_options: { include_usage: true },
          max_tokens: 500,
          temperature: 0.3,
        }),
      },
    );

    if (!groqResponse.ok) {
      const errText = await groqResponse.text();
      const kind = classifyGroqFailure(groqResponse.status, errText);
      console.error(
        `[help-chat] Groq ${kind} error: ${groqResponse.status} ${errText}`,
      );
      // A PERMANENT rejection (the model was retired, the key is rejected) can
      // never clear on its own: help chat is dead for every user until someone
      // deploys a fix. That has to be loud, and the user has to be told the
      // truth rather than "try again later" forever. A transient one (429,
      // 5xx) stays quiet — alerting on those is how a channel becomes noise.
      if (kind === "permanent") {
        await recordAlert({
          severity: "CRITICAL",
          source: ALERT_SOURCES.PROVIDER_GROQ,
          code: ALERT_CODES.PROVIDER_MODEL_UNAVAILABLE,
          message:
            `Groq permanently rejected help-chat model "${GROQ_CHAT_MODEL}" ` +
            `(HTTP ${groqResponse.status}). Help chat is DOWN for every user ` +
            `until the model string is updated and deployed.`,
          context: {
            model: GROQ_CHAT_MODEL,
            status: groqResponse.status,
            providerBody: errText.slice(0, 500),
          },
          entityType: "groq-model",
          entityId: GROQ_CHAT_MODEL,
        });
      }
      // Provider failed → nothing billable, book nothing (no meterUsage call).
      return NextResponse.json(
        {
          error:
            kind === "permanent"
              ? "Help chat is offline. Our team has been alerted. Please use the Feedback tab to reach us in the meantime."
              : "Help chat is busy right now. Please try again in a moment.",
        },
        { status: 502 },
      );
    }

    // Estimate the prompt size once (fallback only). Groq's real usage payload,
    // when present, overrides this.
    const promptChars = messages.reduce((sum, m) => sum + m.content.length, 0);

    // Stream the response back to the client
    const stream = new ReadableStream({
      async start(controller) {
        const reader = groqResponse.body?.getReader();
        if (!reader) {
          controller.close();
          // No stream body at all → treat as no billable usage.
          return;
        }

        const decoder = new TextDecoder();
        let buffer = "";
        // Metering state accumulated across chunks.
        let outputChars = 0;
        let promptTokens: number | undefined;
        let completionTokens: number | undefined;

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed || !trimmed.startsWith("data: ")) continue;
              const data = trimmed.slice(6);
              if (data === "[DONE]") continue;

              try {
                const parsed = JSON.parse(data);
                const content = parsed.choices?.[0]?.delta?.content;
                if (content) {
                  outputChars += content.length;
                  controller.enqueue(
                    new TextEncoder().encode(`data: ${JSON.stringify({ content })}\n\n`),
                  );
                }
                // include_usage emits a trailing chunk with usage set (and, for
                // OpenAI-compatible APIs, an empty choices array).
                if (parsed.usage) {
                  promptTokens = parsed.usage.prompt_tokens ?? promptTokens;
                  completionTokens = parsed.usage.completion_tokens ?? completionTokens;
                }
              } catch {
                // Skip malformed chunks
              }
            }
          }
        } finally {
          // Flush the terminator + close FIRST, but GUARDED: when the client has
          // disconnected the controller is already canceled, so enqueue/close/
          // releaseLock throw ("Controller is already closed"). An unguarded throw
          // here would skip the meter below, silently under-counting canceled
          // chats — Groq still bills a request the client abandoned mid-stream.
          try {
            controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
            controller.close();
          } catch {
            // Client already gone — nothing to flush.
          }
          try {
            reader.releaseLock();
          } catch {
            // Reader already released/errored by the cancel — ignore.
          }
          // Cost-dashboard metering — help chat is user-initiated, so attribute
          // to the session user (requireSession above guarantees userId). Awaited,
          // fail-open. Exact token counts when Groq reported usage; otherwise a
          // ~4-chars/token estimate flagged estimatedQty. Runs UNCONDITIONALLY —
          // a partial stream (client disconnect) still meters whatever was
          // produced, because the controller ops above can no longer throw past
          // this line. Best-effort by design.
          await meterHelpChat(userId, occurredAt, promptChars, outputChars, promptTokens, completionTokens);
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Unknown error";
    console.error(`[help-chat] Error: ${message}`);
    return NextResponse.json(
      { error: "Help chat is temporarily unavailable" },
      { status: 500 },
    );
  }
}
