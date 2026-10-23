/**
 * THE CLIENT HALF OF THE INGREDIENT UPLOAD — one handshake, one implementation.
 *
 * ═══ WHY THIS IS A MODULE AND NOT A THIRD COPY ═════════════════════════════
 * The presign → PUT → keep-only-the-server-minted-key dance had two inline
 * copies (the standalone /editing page's and the composer's Plan path). Owner,
 * 2026-08-08 — *"editing shouldnt be it's own page… built into the plan post
 * flow and also the auto poster slideout when I click on a row"* — would have
 * made it THREE. Three copies of a security-shaped handshake is how one of them
 * quietly stops sending `existingCount` and sails past the per-request caps.
 *
 * ═══ WHAT THE HANDSHAKE GUARANTEES ════════════════════════════════════════
 *   1. `POST /api/editing/requests/upload-url` mints a SERVER-DERIVED key and
 *      signs a PUT with the exact byte length bound into the signature;
 *   2. the browser PUTs straight to storage — it can only upload the file it
 *      was asked about;
 *   3. only the returned `storagePath` is kept. `kind`, `contentType`,
 *      `sizeBytes` and `filename` are re-derived server-side from `HeadObject`
 *      at submit time, so nothing the browser claims about a file is ever
 *      trusted or stored.
 *
 * ⚠️ FILES GO UP ONE AT A TIME, DELIBERATELY. `existingCount`/`existingBytes`
 * are how the presign route applies the per-request caps; a parallel fan-out
 * would send the same stale totals with every call and sail past both.
 */
import type { IngredientKind } from "@/lib/editor/ingredients";

/** One file staged for an edit request but not yet submitted. */
export interface StagedIngredient {
  storagePath: string;
  filename: string;
  kind: IngredientKind;
  sizeBytes: number;
}

export interface StageIngredientsResult {
  /** The full staged list AFTER this batch — hand it straight to setState. */
  readonly staged: StagedIngredient[];
  /** User-facing refusal copy, or null. The batch stops at the first one. */
  readonly error: string | null;
}

async function readJson<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/**
 * Upload `files` as edit-request ingredients, on top of whatever is `existing`.
 *
 * NEVER THROWS. Every failure comes back as `error` — a refused file must leave
 * the caller's already-staged list intact, because the alternative is a creator
 * losing four good uploads to one unsupported fifth.
 */
export async function stageIngredientFiles(
  files: FileList | readonly File[],
  existing: readonly StagedIngredient[],
  opts?: {
    /** Cap from the caller (`MAX_INGREDIENTS_PER_REQUEST`) and its copy. */
    readonly max?: number;
    readonly maxMessage?: string;
    /** Called after EACH file so a long batch shows progress. */
    readonly onStaged?: (staged: StagedIngredient[]) => void;
    /**
     * ⛳ WHAT THE PRESIGN ROUTE IS TOLD IS ALREADY ON *THIS REQUEST*.
     *
     * Defaults to the running total of `existing` + this batch, which is right
     * for the single-post flow: one tray is one `EditRequest`.
     *
     * ⚠️ IT IS NOT RIGHT FOR THE BULK ORGANISER, and that is why this exists.
     * There, material is uploaded BEFORE it is filed into videos (owner,
     * 2026-08-12: upload your material, *then* organise it), so at presign time
     * the request a file will end up on does not exist yet. The honest advisory
     * value is therefore `{ count: 0, bytes: 0 }` — the tray of thirty is
     * thirty files spread across several requests, not one request of thirty,
     * and reporting the batch total would refuse the eleventh upload of a
     * perfectly legal batch.
     *
     * Nothing is weakened by that: the route's own docblock calls these
     * ADVISORY, and the authoritative per-request caps are re-applied over the
     * ACTUAL key list at submit (`verifyIngredientObjects`, and again inside
     * `createEditRequest`), where they cannot be under-reported. The organiser
     * additionally refuses an eleventh file into one video client-side, so the
     * caps are stated to the creator before they can be hit.
     */
    readonly advisoryTotals?: { readonly count: number; readonly bytes: number };
  },
): Promise<StageIngredientsResult> {
  // A local running copy, not the caller's state: React state updates are
  // async, so a second file in the same batch would otherwise be presigned
  // against the totals from before the first one.
  let staged = [...existing];
  const max = opts?.max;

  try {
    for (const file of Array.from(files)) {
      if (max !== undefined && staged.length >= max) {
        return {
          staged,
          error: opts?.maxMessage ?? `A request can hold at most ${max} files.`,
        };
      }

      const presign = await fetch("/api/editing/requests/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: file.name,
          contentType: file.type,
          sizeBytes: file.size,
          existingCount: opts?.advisoryTotals?.count ?? staged.length,
          existingBytes:
            opts?.advisoryTotals?.bytes ??
            staged.reduce((n, a) => n + a.sizeBytes, 0),
        }),
      });
      const target = await readJson<{
        uploadUrl?: string;
        storagePath?: string;
        filename?: string;
        kind?: IngredientKind;
        contentType?: string;
        error?: string;
      }>(presign);

      if (!presign.ok || !target?.uploadUrl || !target.storagePath) {
        // The route's `error` is already user-facing copy (unsupported type,
        // too large, too many, plan not eligible).
        return {
          staged,
          error: target?.error ?? "That file couldn't be uploaded.",
        };
      }

      const put = await fetch(target.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": target.contentType ?? file.type },
        body: file,
      });
      if (!put.ok) {
        return { staged, error: "That upload didn't finish. Try again." };
      }

      staged = [
        ...staged,
        {
          storagePath: target.storagePath,
          filename: target.filename ?? file.name,
          kind: target.kind ?? "VIDEO",
          sizeBytes: file.size,
        },
      ];
      opts?.onStaged?.(staged);
    }
  } catch {
    return { staged, error: "Network error while uploading. Try again." };
  }

  return { staged, error: null };
}

/**
 * Drop staged bytes AT THE MOMENT OF ABANDONMENT rather than leaving them for
 * the TTL sweep. The DELETE re-asserts ownership per key server-side, so this
 * can never become an arbitrary-object-deletion primitive.
 *
 * Best effort: a failed cleanup must never surface to the creator, whose file
 * is already gone from the tray either way.
 */
export async function discardStagedIngredients(
  storagePaths: readonly string[],
): Promise<void> {
  if (storagePaths.length === 0) return;
  try {
    await fetch("/api/editing/requests/upload-url", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ storagePaths: [...storagePaths] }),
    });
  } catch {
    // Intentionally silent.
  }
}
