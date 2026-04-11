/**
 * POST /api/help/chat — AI help bot powered by Groq (Llama 3.3 70B)
 *
 * Accepts { message: string, history: Array<{role, content}> }
 * Returns a streaming text response (SSE).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { HELP_SYSTEM_PROMPT } from "@/lib/help/system-prompt";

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
    const groqResponse = await fetch(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "llama-3.3-70b-versatile",
          messages,
          stream: true,
          max_tokens: 500,
          temperature: 0.3,
        }),
      },
    );

    if (!groqResponse.ok) {
      const errText = await groqResponse.text();
      console.error(`[help-chat] Groq error: ${groqResponse.status} ${errText}`);
      return NextResponse.json(
        { error: "Help chat is temporarily unavailable" },
        { status: 502 },
      );
    }

    // Stream the response back to the client
    const stream = new ReadableStream({
      async start(controller) {
        const reader = groqResponse.body?.getReader();
        if (!reader) {
          controller.close();
          return;
        }

        const decoder = new TextDecoder();
        let buffer = "";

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
                  controller.enqueue(
                    new TextEncoder().encode(`data: ${JSON.stringify({ content })}\n\n`),
                  );
                }
              } catch {
                // Skip malformed chunks
              }
            }
          }
        } finally {
          controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
          controller.close();
          reader.releaseLock();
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
