"use client";

/**
 * Settings → Password card.
 *
 * In-app password change: current password + new password + confirm, posted
 * to /api/auth/change-password. Built for coaching/managed accounts that get
 * emailed a random password and previously had to round-trip through
 * forgot-password to pick their own.
 *
 * The card is always shown — the client can't know whether the account has a
 * passwordHash. Google-only accounts get the API's clear "uses Google
 * sign-in" message back as the inline error. Confirm-match and the min-length
 * policy (same as register) are pre-checked client-side for fast feedback,
 * but the API re-validates both — never trust the client.
 */
import { useState } from "react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useToast } from "@/lib/toast-context";
import { KeyRound, Lock, AlertCircle } from "lucide-react";

/** Pull a human-readable message out of either error shape the API returns:
 *  a plain string, or zod's flattened `{ field: ["msg"] }` map. */
function extractErrorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const first = Object.values(error).flat()[0];
    if (typeof first === "string") return first;
  }
  return "Failed to update password";
}

export function PasswordSection() {
  const toast = useToast();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    if (newPassword.length < 8) {
      setError("New password must be at least 8 characters");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("New passwords do not match");
      return;
    }

    setIsSaving(true);
    try {
      const res = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        setError(extractErrorMessage(data?.error));
        return;
      }

      toast.success("Password updated");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Card className="p-4" data-tutorial="settings-password">
      <div className="flex items-center gap-3 mb-6">
        <div className="rounded-xl border border-themed bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] p-2.5 text-[var(--color-primary)]">
          <KeyRound className="h-5 w-5" />
        </div>
        <h2 className="text-lg font-semibold text-themed">Password</h2>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] p-3 text-sm text-[var(--color-danger)]">
            <AlertCircle size={16} className="shrink-0" />
            <p>{error}</p>
          </div>
        )}

        <div>
          <label className="text-sm text-themed-muted mb-1.5 block">
            Current password
          </label>
          <Input
            type="password"
            icon={Lock}
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            required
          />
        </div>

        <div>
          <label className="text-sm text-themed-muted mb-1.5 block">
            New password
          </label>
          <Input
            type="password"
            icon={Lock}
            autoComplete="new-password"
            placeholder="At least 8 characters"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            required
          />
        </div>

        <div>
          <label className="text-sm text-themed-muted mb-1.5 block">
            Confirm new password
          </label>
          <Input
            type="password"
            icon={Lock}
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            required
          />
        </div>

        <Button
          type="submit"
          variant="secondary"
          size="sm"
          isLoading={isSaving}
          disabled={!currentPassword || !newPassword || !confirmPassword}
        >
          Update password
        </Button>
      </form>
    </Card>
  );
}
