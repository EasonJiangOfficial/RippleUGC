"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useEffect, useMemo, useState } from "react";
import { UserPlus, Link2, Trash2 } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { AdminSectionHeader } from "./AdminSectionHeader";
import {
  readAdminApiResponse,
  describeAdminApiError,
} from "@/lib/admin/api-fetch";

interface StaffRow {
  userId: string;
  email: string;
  name: string | null;
  role: string;
  createdAt: string;
  hasVaProfile: boolean;
}

type StaffRole = "EDITOR" | "HEAD_EDITOR" | "VA";

const ROLE_LABELS: Record<StaffRole, string> = {
  EDITOR: "Editor",
  HEAD_EDITOR: "Head editor",
  VA: "VA",
};

const inputCls =
  "glass-input h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-sm text-themed";

/** IANA zones from the runtime when available, else a small curated fallback
 *  (mirrors AdminVaShiftCard.timezoneOptions). */
function timezoneOptions(): string[] {
  const intl = Intl as typeof Intl & {
    supportedValuesOf?: (k: string) => string[];
  };
  try {
    if (typeof intl.supportedValuesOf === "function") {
      return intl.supportedValuesOf("timeZone");
    }
  } catch {
    /* fall through */
  }
  return [
    "America/Los_Angeles",
    "America/Denver",
    "America/Chicago",
    "America/New_York",
    "Europe/London",
    "Europe/Berlin",
    "Asia/Manila",
    "Asia/Kolkata",
    "UTC",
  ];
}

const DEFAULT_TZ = "America/Los_Angeles";

interface AdminInHouseStaffCardProps {
  /** Called after a create/revoke so the parent can refresh VA rosters. */
  onStaffChange?: () => void;
}

/**
 * In-house staff provisioning card (Ultra). Mint an EDITOR / HEAD_EDITOR / VA
 * account with a chosen email + password. Staff are ALWAYS created under the
 * Ripple PLATFORM org — Ultra is a done-for-you tier Ripple runs, so staff work
 * for Ripple, not for any external brand — so there is NO org selector. The
 * password is `type="password"` with `autoComplete="new-password"` and is NEVER
 * rendered back, logged, or put in a URL.
 */
export function AdminInHouseStaffCard({
  onStaffChange,
}: AdminInHouseStaffCardProps) {
  const tzOptions = useMemo(timezoneOptions, []);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<StaffRole>("EDITOR");
  const [timezone, setTimezone] = useState(DEFAULT_TZ);
  const [shiftStart, setShiftStart] = useState("09:00");
  const [shiftEnd, setShiftEnd] = useState("17:00");

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formOk, setFormOk] = useState<string | null>(null);

  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [staffLoading, setStaffLoading] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  // The resolved platform org id, returned by the staff GET — needed to revoke
  // a seat (DELETE requires brandId). null until the first load resolves it.
  const [platformOrgId, setPlatformOrgId] = useState<string | null>(null);

  const loadStaff = useCallback(async () => {
    setStaffLoading(true);
    try {
      // No brandId param — the API defaults to the Ripple platform org and
      // returns its resolved id so revoke can target it.
      const res = await fetch("/api/admin/ultra/staff");
      const data = await readAdminApiResponse<{
        staff: StaffRow[];
        brandId: string | null;
      }>(res);
      setStaff(data?.staff ?? []);
      setPlatformOrgId(data?.brandId ?? null);
    } catch (err) {
      setFormError(describeAdminApiError(err));
      setStaff([]);
    } finally {
      setStaffLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStaff();
  }, [loadStaff]);

  const passwordTooShort = password.length > 0 && password.length < 12;
  const passwordMismatch = confirm.length > 0 && password !== confirm;
  const canSubmit =
    email.trim().length > 0 &&
    password.length >= 12 &&
    password === confirm &&
    !submitting;

  const handleSubmit = async () => {
    setFormError(null);
    setFormOk(null);
    // Client-side guard; the server re-validates regardless (never trusted).
    if (password.length < 12) {
      setFormError("Password must be at least 12 characters long.");
      return;
    }
    if (password !== confirm) {
      setFormError("Passwords do not match.");
      return;
    }

    setSubmitting(true);
    try {
      // No brandId — the server creates the staffer under the Ripple platform org.
      const payload: Record<string, unknown> = {
        email: email.trim(),
        password,
        role,
      };
      if (name.trim()) payload.name = name.trim();
      if (role === "VA") {
        payload.timezone = timezone;
        // Both provided → an explicit shift; the server enforces start < end.
        payload.workingHours =
          shiftStart && shiftEnd ? { start: shiftStart, end: shiftEnd } : null;
      }

      const res = await fetch("/api/admin/ultra/staff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      await readAdminApiResponse(res);

      // Clear the credential fields immediately — never keep the password around.
      setPassword("");
      setConfirm("");
      setEmail("");
      setName("");
      setFormOk(`${ROLE_LABELS[role]} account created.`);
      await loadStaff();
      onStaffChange?.();
    } catch (err) {
      setFormError(describeAdminApiError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (userId: string) => {
    if (!platformOrgId) return;
    setRevokingId(userId);
    setFormError(null);
    setFormOk(null);
    try {
      const res = await fetch("/api/admin/ultra/staff", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, brandId: platformOrgId }),
      });
      await readAdminApiResponse(res);
      await loadStaff();
      onStaffChange?.();
    } catch (err) {
      setFormError(describeAdminApiError(err));
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <Card className="p-5 space-y-4">
      <AdminSectionHeader
        eyebrow="Ultra managed"
        title={<>In-house <em>staff</em></>}
        description="Create in-house editor and VA accounts with a custom email + password."
        icon={UserPlus}
        accent="emerald"
      />
      {/* People-language, not org-language: the platform org is invisible
          plumbing (owner directive). */}

      {formError && (
        <p
          role="alert"
          className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-3 py-2 text-sm text-[var(--color-danger)]"
        >
          {formError}
        </p>
      )}
      {formOk && (
        <p className="rounded-lg border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] px-3 py-2 text-sm text-[var(--color-success)]">
          {formOk}
        </p>
      )}

      <p className="text-xs text-themed-muted">
        Staff work for Ripple — assign them to creators after creating.
      </p>

      <div className="grid gap-4 md:grid-cols-2">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-themed-muted">Role</span>
          <Select value={role || "__empty__"} onValueChange={(v) => setRole(v as StaffRole)}>
            <SelectTrigger className={inputCls}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>

            <SelectItem value="EDITOR">Editor</SelectItem>
            <SelectItem value="HEAD_EDITOR">Head editor</SelectItem>
            <SelectItem value="VA">VA</SelectItem>
                      </SelectContent>
          </Select>
        </label>

        <label className="block space-y-1">
          <span className="text-xs font-medium text-themed-muted">Email</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="off"
            placeholder="editor@ripple.team"
            className={inputCls}
          />
        </label>

        <label className="block space-y-1">
          <span className="text-xs font-medium text-themed-muted">
            Name <span className="text-themed-dim">(optional)</span>
          </span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="off"
            className={inputCls}
          />
        </label>

        <label className="block space-y-1">
          <span className="text-xs font-medium text-themed-muted">Password</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            className={inputCls}
          />
          {passwordTooShort && (
            <span className="text-xs text-[var(--color-danger)]">
              At least 12 characters.
            </span>
          )}
        </label>

        <label className="block space-y-1">
          <span className="text-xs font-medium text-themed-muted">
            Confirm password
          </span>
          <input
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="new-password"
            className={inputCls}
          />
          {passwordMismatch && (
            <span className="text-xs text-[var(--color-danger)]">Passwords do not match.</span>
          )}
        </label>
      </div>

      {role === "VA" && (
        <div className="grid gap-4 border-t border-themed pt-4 md:grid-cols-3">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-themed-muted">Timezone</span>
            <Select value={timezone || "__empty__"} onValueChange={(v) => setTimezone(v)}>
              <SelectTrigger className={inputCls}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>

              {tzOptions.map((tz) => (
                <SelectItem key={tz} value={tz}>
                  {tz}
                </SelectItem>
              ))}
                          </SelectContent>
            </Select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-themed-muted">
              Shift start
            </span>
            <input
              type="time"
              value={shiftStart}
              onChange={(e) => setShiftStart(e.target.value)}
              className={inputCls}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-themed-muted">Shift end</span>
            <input
              type="time"
              value={shiftEnd}
              onChange={(e) => setShiftEnd(e.target.value)}
              className={inputCls}
            />
          </label>
          <p className="md:col-span-3 text-xs text-themed-dim">
            The shift + breaks can be fine-tuned after creation from the VA shift
            editor below.
          </p>
        </div>
      )}

      <button
        type="button"
        disabled={!canSubmit}
        onClick={() => void handleSubmit()}
        className="glass-button-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50"
      >
        {submitting ? (
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
        ) : (
          <Link2 className="h-4 w-4" />
        )}
        Create staff account
      </button>

      {/* Existing in-house staff */}
      <div className="space-y-2 border-t border-themed pt-4">
        <p className="text-xs font-medium text-themed-muted">
          Existing in-house staff
        </p>
        {staffLoading ? (
          <p className="text-xs text-themed-muted">Loading staff…</p>
        ) : staff.length === 0 ? (
          <p className="text-xs text-themed-dim">
            No editor or VA seats yet.
          </p>
        ) : (
          staff.map((s) => (
            <div
              key={s.userId}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-themed p-2 text-sm"
            >
              <span className="min-w-0 text-themed">
                <span className="font-medium">{s.name || s.email}</span>
                <span className="ml-2 text-xs text-themed-dim">
                  {ROLE_LABELS[s.role as StaffRole] ?? s.role}
                  {s.role === "VA" && !s.hasVaProfile ? " · shift not set" : ""}
                </span>
              </span>
              <button
                type="button"
                disabled={revokingId === s.userId}
                onClick={() => void handleRevoke(s.userId)}
                className="inline-flex items-center gap-1 text-xs text-[var(--color-danger)] hover:text-[var(--color-danger)] disabled:opacity-50"
              >
                {revokingId === s.userId ? (
                  <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                Revoke
              </button>
            </div>
          ))
        )}
      </div>
    </Card>
  );
}
