"use client";

/**
 * The creator's "Require approval by default" (Settings -> My planner,
 * `User.requireApprovalByDefault`, owner 2026-10-23), for the client toggles
 * that open on a post that does not exist yet (composer, batch panel, the
 * slide-out's new-post form). A row that already exists shows its own stored
 * value; the server writes this same default on every row it mints.
 *
 * One `/api/user/profile` read per page load, shared by every caller. Settings
 * writes the new value through `setRequireApprovalDefault` so a later composer
 * in the same session opens on it without a refetch.
 */
import { useEffect, useState } from "react";
import { newPostRequireApproval } from "@/lib/posts/new-post-defaults";

let known: boolean | null = null;
let pending: Promise<boolean> | null = null;
const listeners = new Set<(value: boolean) => void>();

function publish(value: boolean) {
  known = value;
  for (const listener of listeners) listener(value);
}

function load(): Promise<boolean> {
  pending ??= fetch("/api/user/profile")
    .then((res) => (res.ok ? res.json() : null))
    .then((profile: { requireApprovalByDefault?: boolean } | null) => {
      const value = newPostRequireApproval(profile);
      publish(value);
      return value;
    })
    .catch(() => {
      // Unknown stays unknown: callers keep NEW_POST_REQUIRE_APPROVAL, and the
      // next mount retries.
      pending = null;
      return newPostRequireApproval(null);
    });
  return pending;
}

/** Settings calls this after a successful save. */
export function setRequireApprovalDefault(value: boolean): void {
  pending = Promise.resolve(value);
  publish(value);
}

/** `null` until known. */
export function useRequireApprovalDefault(): boolean | null {
  const [value, setValue] = useState<boolean | null>(known);
  useEffect(() => {
    listeners.add(setValue);
    if (known != null) setValue(known);
    else void load();
    return () => {
      listeners.delete(setValue);
    };
  }, []);
  return value;
}
