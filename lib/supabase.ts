/**
 * Supabase server client — uses service role key for server-side operations.
 * Used for Storage operations (video uploads, downloads, deletions).
 */
import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.SUPABASE_URL!;
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;

export const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
  auth: { persistSession: false },
});

/** The Supabase Storage bucket name for video uploads. */
export const STORAGE_BUCKET = "videos";
