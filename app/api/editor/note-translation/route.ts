import { z } from "zod";
import { LOCALE_CODES } from "@/lib/i18n/locales";
import { checkRateLimit } from "@/lib/rate-limit";
import { loadEditorNote } from "@/lib/editor/note-translation-source";
import { translateEditorNote } from "@/lib/editor/note-translation";

const Input = z.object({
  kind: z.enum(["request", "post"]),
  id: z.string().min(1).max(200),
  field: z.enum(["original", "revision"]),
  locale: z.enum(LOCALE_CODES),
}).strict();
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: Request) {
  const body = await request.text().catch(() => "");
  if (body.length > 1024) return json({ error: "Invalid note request" }, 400);
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return json({ error: "Invalid note request" }, 400); }
  const input = Input.safeParse(parsed);
  if (!input.success) return json({ error: "Invalid note request" }, 400);
  const { locale, ...source } = input.data;
  try {
    const loaded = await loadEditorNote(source);
    if (loaded.error) return loaded.error;
    const rate = await checkRateLimit(`editor-note-read:${loaded.userId}`, { maxRequests: 120, windowSec: 60, failClosed: true });
    if (!rate.allowed) return json({ error: "Translation limit reached" }, 429);
    const result = await translateEditorNote(source, loaded.original, locale, loaded.userId);
    // Authorization can be revoked, a request claimed, or a revision changed
    // during a provider call/cache read. Recheck the same source before return.
    const fresh = await loadEditorNote(source);
    if (fresh.error) return fresh.error;
    if (fresh.userId !== loaded.userId || fresh.original !== loaded.original) return json({ error: "Note changed; refresh and retry" }, 409);
    return json({ ...result, original: loaded.original, targetLocale: locale });
  } catch {
    // No note bodies, provider payloads, URLs, or credentials in logs/errors.
    return json({ error: "Translation unavailable; the original is unchanged" }, 503);
  }
}
