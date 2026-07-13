/**
 * safe-json — read a `Response` body as JSON without ever throwing.
 *
 * `Response.json()` throws `SyntaxError: Unexpected end of JSON input` on an
 * empty body (a bare 500 with no envelope, a network hiccup that truncates
 * the response, etc.) — that raw parser exception was leaking straight into
 * user-facing toasts (the "Unexpected end of JSON input" bug). Every client
 * call site that parses a fetch response should go through this instead of
 * calling `res.json()` directly.
 */
export async function safeJson<T = unknown>(res: Response): Promise<T | null> {
  let text: string;
  try {
    text = await res.text();
  } catch {
    // Body already consumed, stream errored, etc. — never throw.
    return null;
  }
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}
