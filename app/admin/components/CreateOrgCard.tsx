"use client";

/**
 * CreateOrgCard — a single admin "Create X Account" card with the org type
 * baked in.
 *
 * The admin panel renders TWO of these: one for `orgType="BRAND"` ("Create
 * Brand Account") and one for `orgType="COMMUNITY"` ("Create Community"). The
 * card IS the choice — there is no in-form account-type selector. Each card
 * owns its own collapse/expand + form state so the two never interfere, and
 * each posts to the existing create API with its fixed `orgType`.
 *
 * All org-type-dependent copy/validation lives in the pure `createOrgForm`
 * leaf so this component stays a thin, presentational shell.
 */

import { useState } from "react";
import {
  Building2,
  Users2,
  Plus,
  Loader2,
  Globe,
  Image,
  Palette,
  Eye,
  EyeOff,
} from "lucide-react";
import {
  type CreateOrgForm,
  type OrgTypeOption,
  accountNoun,
  accountDescription,
  emptyCreateOrgForm,
  isCommunityOrgType,
  validateCreateOrgForm,
} from "./createOrgForm";

interface CreateOrgCardProps {
  /** Fixed org type for this card — determines copy + the value POSTed. */
  orgType: OrgTypeOption;
  onCreateBrand: (
    form: CreateOrgForm,
  ) => Promise<{ success: boolean; error?: string; brandName?: string }>;
  onLoadStats: () => void;
}

export default function CreateOrgCard({
  orgType,
  onCreateBrand,
  onLoadStats,
}: CreateOrgCardProps) {
  const noun = accountNoun(orgType);
  const community = isCommunityOrgType(orgType);
  const HeadingIcon = community ? Users2 : Building2;

  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<CreateOrgForm>(() => emptyCreateOrgForm(orgType));
  const [creating, setCreating] = useState(false);
  const [msg, setMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [showPassword, setShowPassword] = useState(false);

  const handleCreate = async () => {
    const validationError = validateCreateOrgForm(form);
    if (validationError) {
      setMsg({ type: "error", text: validationError });
      return;
    }
    setCreating(true);
    setMsg(null);
    try {
      const result = await onCreateBrand(form);
      if (!result.success) {
        setMsg({ type: "error", text: result.error ?? `Failed to create ${noun.toLowerCase()}` });
      } else {
        setMsg({ type: "success", text: `${noun} "${result.brandName}" created successfully.` });
        // Clear fields but keep this card's fixed org type.
        setForm(emptyCreateOrgForm(orgType));
        setShowPassword(false);
        onLoadStats();
      }
    } catch (err: unknown) {
      const text = err instanceof Error ? err.message : `Failed to create ${noun.toLowerCase()}`;
      setMsg({ type: "error", text });
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="rounded-xl border border-themed bg-[var(--surface)] max-w-2xl p-6">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-themed flex items-center gap-2">
          <HeadingIcon className="w-5 h-5 text-themed-muted" />
          Create {noun} Account
        </h2>
        <button
          onClick={() => {
            setOpen(!open);
            setMsg(null);
          }}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors border border-themed bg-[var(--surface-secondary)] hover:bg-[var(--surface)] text-themed"
        >
          <Plus className="w-3.5 h-3.5" />
          {open ? "Cancel" : `New ${noun}`}
        </button>
      </div>

      <p className="-mt-2 mb-4 text-[11px] text-themed-dim">{accountDescription(orgType)}</p>

      {open && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-themed-muted mb-1.5">{noun} Name *</label>
              <input
                value={form.brandName}
                onChange={(e) => setForm({ ...form, brandName: e.target.value })}
                className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-10 px-3 text-sm text-themed"
                placeholder={community ? "Creator Catalyst" : "Acme Corp"}
              />
            </div>
            <div>
              <label className="block text-xs text-themed-muted mb-1.5">Email *</label>
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-10 px-3 text-sm text-themed"
                placeholder="brand@example.com"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-themed-muted mb-1.5">Password *</label>
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-10 px-3 pr-10 text-sm text-themed"
                placeholder="Min 8 characters"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-themed-dim hover:text-themed-muted"
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-themed-muted mb-1.5">
                <Globe className="w-3 h-3 inline mr-1" />
                Website URL
              </label>
              <input
                value={form.brandWebsite}
                onChange={(e) => setForm({ ...form, brandWebsite: e.target.value })}
                className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-10 px-3 text-sm text-themed"
                placeholder="https://example.com"
              />
            </div>
            <div>
              <label className="block text-xs text-themed-muted mb-1.5">
                {/* eslint-disable-next-line jsx-a11y/alt-text -- lucide icon, not an <img> */}
                <Image className="w-3 h-3 inline mr-1" />
                Logo URL
              </label>
              <input
                value={form.brandLogo}
                onChange={(e) => setForm({ ...form, brandLogo: e.target.value })}
                className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-10 px-3 text-sm text-themed"
                placeholder="https://example.com/logo.png"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-themed-muted mb-1.5">
              <Palette className="w-3 h-3 inline mr-1" />
              {noun} Colors
            </label>
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={form.primaryColor}
                  onChange={(e) => setForm({ ...form, primaryColor: e.target.value })}
                  className="h-10 w-10 cursor-pointer rounded-lg border border-themed bg-transparent p-0.5"
                  aria-label="Primary color"
                />
                <span className="text-xs text-themed-dim">Primary</span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={form.secondaryColor}
                  onChange={(e) => setForm({ ...form, secondaryColor: e.target.value })}
                  className="h-10 w-10 cursor-pointer rounded-lg border border-themed bg-transparent p-0.5"
                  aria-label="Secondary color"
                />
                <span className="text-xs text-themed-dim">Secondary</span>
              </div>
              <div
                className="h-10 flex-1 rounded-lg border border-themed"
                style={{ background: `linear-gradient(135deg, ${form.primaryColor}, ${form.secondaryColor})` }}
              />
            </div>
          </div>

          {msg && (
            <div
              className={`px-3 py-2 rounded-lg text-sm ${
                msg.type === "success"
                  ? "bg-emerald-500/10 text-emerald-400"
                  : "bg-red-500/10 text-red-400"
              }`}
            >
              {msg.text}
            </div>
          )}

          <button
            onClick={handleCreate}
            disabled={creating}
            className="px-6 py-2.5 rounded-xl text-sm font-medium transition-colors disabled:opacity-50 flex items-center gap-2 border border-themed bg-[var(--surface-secondary)] hover:bg-[var(--surface)] text-themed"
          >
            {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
            {creating ? "Creating..." : `Create ${noun} Account`}
          </button>
        </div>
      )}
    </div>
  );
}
