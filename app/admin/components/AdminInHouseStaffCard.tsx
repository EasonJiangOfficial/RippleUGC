"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { UserPlus, Loader2, Link2, Trash2 } from "lucide-react";
import { AdminSectionHeader } from "./AdminSectionHeader";
import {
  readAdminApiResponse,
  describeAdminApiError,
} from "@/lib/admin/api-fetch";

/** Org row shape reused from AdminUltraTab's `brands` list. */
interface BrandRow {
  id: string;
  email: string;
  brandName: string | null;
}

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
  brands: BrandRow[];
  /** Called after a create/revoke so the parent can refresh VA rosters. */
  onStaffChange?: () => void;
}

/**
 * In-house staff provisioning card (Ultra). Mint an EDITOR / HEAD_EDITOR / VA
 * account with a chosen email + password and attach it to a chosen org. The
 * org dropdown default-selects the "Ripple" org (case-insensitive) when one
 * exists; the password is `type="password"` with `autoComplete="new-password"`
 * and is NEVER rendered back, logged, or put in a URL.
 */
export function AdminInHouseStaffCard({
  brands,
  onStaffChange,
}: AdminInHouseStaffCardProps) {
  const tzOptions = useMemo(timezoneOptions, []);

  // Default-select the org literally named "Ripple" (case-insensitive) — never
  // a hardcoded id, so it works across environments/seeds.
  const rippleOrgId = useMemo(() => {
    const match = brands.find(
      (b) => (b.brandName ?? "").trim().toLowerCase() === "ripple",
    );
    return match?.id ?? "";
  }, [brands]);

  const [brandId, setBrandId] = useState("");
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

  // Once the org list arrives, preselect Ripple if the admin hasn't chosen yet.
  useEffect(() => {
    if (!brandId && rippleOrgId) setBrandId(rippleOrgId);
  }, [rippleOrgId, brandId]);

  const loadStaff = useCallback(async (orgId: string) => {
    if (!orgId) {
      setStaff([]);
      return;
    }
    setStaffLoading(true);
    try {
      const res = await fetch(
        `/api/admin/ultra/staff?brandId=${encodeURIComponent(orgId)}`,
      );
      const data = await readAdminApiResponse<{ staff: StaffRow[] }>(res);
      setStaff(data?.staff ?? []);
    } catch (err) {
      setFormError(describeAdminApiError(err));
      setStaff([]);
    } finally {
      setStaffLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStaff(brandId);
  }, [brandId, loadStaff]);

  const passwordTooShort = password.length > 0 && password.length < 12;
  const passwordMismatch = confirm.length > 0 && password !== confirm;
  const canSubmit =
    !!brandId &&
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
    if (!brandId) {
      setFormError("Select an organization first.");
      return;
    }

    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        email: email.trim(),
        password,
        brandId,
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
      await loadStaff(brandId);
      onStaffChange?.();
    } catch (err) {
      setFormError(describeAdminApiError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (userId: string) => {
    setRevokingId(userId);
    setFormError(null);
    setFormOk(null);
    try {
      const res = await fetch("/api/admin/ultra/staff", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, brandId }),
      });
      await readAdminApiResponse(res);
      await loadStaff(brandId);
      onStaffChange?.();
    } catch (err) {
      setFormError(describeAdminApiError(err));
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="rounded-xl border border-themed bg-[var(--surface)] p-6 space-y-4">
      <AdminSectionHeader
        eyebrow="Ultra managed"
        title={<>In-house <em>staff</em></>}
        description="Create in-house editor and VA accounts with a custom email + password and attach them to an org."
        icon={UserPlus}
        accent="emerald"
      />

      {formError && (
        <p
          role="alert"
          className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-600 dark:text-red-300"
        >
          {formError}
        </p>
      )}
      {formOk && (
        <p className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-600 dark:text-emerald-300">
          {formOk}
        </p>
      )}

      {brands.length === 0 || !rippleOrgId ? (
        <p className="text-xs text-themed-muted">
          {brands.length === 0
            ? "No organizations exist yet — create one from the Manage tab first."
            : 'No org named "Ripple" found — pick an org below, or create one from the Manage tab.'}
        </p>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-themed-muted">Organization</span>
          <select
            value={brandId}
            onChange={(e) => setBrandId(e.target.value)}
            className={inputCls}
          >
            <option value="">Select organization…</option>
            {brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.brandName || b.email}
              </option>
            ))}
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-xs font-medium text-themed-muted">Role</span>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as StaffRole)}
            className={inputCls}
          >
            <option value="EDITOR">Editor</option>
            <option value="HEAD_EDITOR">Head editor</option>
            <option value="VA">VA</option>
          </select>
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
            <span className="text-xs text-red-500">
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
            <span className="text-xs text-red-500">Passwords do not match.</span>
          )}
        </label>
      </div>

      {role === "VA" && (
        <div className="grid gap-4 border-t border-themed pt-4 md:grid-cols-3">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-themed-muted">Timezone</span>
            <select
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className={inputCls}
            >
              {tzOptions.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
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
        className="glass-button-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
      >
        {submitting ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Link2 className="h-4 w-4" />
        )}
        Create staff account
      </button>

      {/* Existing staff for the selected org */}
      <div className="space-y-2 border-t border-themed pt-4">
        <p className="text-xs font-medium text-themed-muted">
          Existing in-house staff
        </p>
        {staffLoading ? (
          <p className="text-xs text-themed-muted">Loading staff…</p>
        ) : staff.length === 0 ? (
          <p className="text-xs text-themed-dim">
            No editor or VA seats for this org yet.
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
                className="inline-flex items-center gap-1 text-xs text-red-400 hover:text-red-300 disabled:opacity-50"
              >
                {revokingId === s.userId ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                Revoke
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
