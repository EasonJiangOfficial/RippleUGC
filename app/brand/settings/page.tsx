"use client";

import { useEffect, useState, useCallback } from "react";
import { signOut, useSession } from "next-auth/react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";
import { motion, AnimatePresence } from "framer-motion";
import {
  Building2,
  Globe,
  Image,
  Palette,
  CreditCard,
  Shield,
  Trash2,
  Plus,
  ChevronDown,
  ChevronUp,
  Star,
  X,
  Save,
  User,
  Check,
} from "lucide-react";

// ─── Types ──────────────────────────────────────────────────────────────────

interface BrandSettings {
  brandName: string;
  contactName: string;
  websiteUrl: string;
  logoUrl: string;
  brandColors: {
    primary: string;
    secondary: string;
  };
}

type PaymentMethodType = "PAYPAL" | "WISE" | "GUSTO" | "WIRE";

interface PaymentMethod {
  id: string;
  type: PaymentMethodType;
  isDefault: boolean;
  config: Record<string, string>;
  createdAt: string;
}

interface PaymentMethodForm {
  type: PaymentMethodType;
  config: Record<string, string>;
  isDefault: boolean;
}

// ─── Payment Config Definitions ─────────────────────────────────────────────

const PAYMENT_CONFIG_FIELDS: Record<
  PaymentMethodType,
  { key: string; label: string; placeholder: string; type?: string }[]
> = {
  PAYPAL: [
    { key: "email", label: "PayPal Email", placeholder: "payments@example.com" },
  ],
  WISE: [
    { key: "email", label: "Wise Email", placeholder: "payments@example.com" },
    { key: "apiKey", label: "API Key", placeholder: "wise-api-key...", type: "password" },
  ],
  GUSTO: [
    { key: "apiKey", label: "API Key", placeholder: "gusto-api-key...", type: "password" },
    { key: "companyId", label: "Company ID", placeholder: "company-123" },
  ],
  WIRE: [
    { key: "bankName", label: "Bank Name", placeholder: "Chase Bank" },
    { key: "accountNumber", label: "Account Number", placeholder: "****1234", type: "password" },
    { key: "routingNumber", label: "Routing Number", placeholder: "021000021" },
  ],
};

const PAYMENT_TYPE_LABELS: Record<PaymentMethodType, string> = {
  PAYPAL: "PayPal",
  WISE: "Wise",
  GUSTO: "Gusto",
  WIRE: "Wire Transfer",
};

// ─── Helpers ────────────────────────────────────────────────────────────────

function buildEmptyPaymentForm(): PaymentMethodForm {
  return { type: "PAYPAL", config: { email: "" }, isDefault: false };
}

function buildConfigForType(type: PaymentMethodType): Record<string, string> {
  const fields = PAYMENT_CONFIG_FIELDS[type];
  const config: Record<string, string> = {};
  for (const field of fields) {
    config[field.key] = "";
  }
  return config;
}

// ─── Main Component ─────────────────────────────────────────────────────────

export default function BrandSettingsPage() {
  const { data: session } = useSession();
  const toast = useToast();

  // Loading states
  const [isLoading, setIsLoading] = useState(true);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isSavingColors, setIsSavingColors] = useState(false);
  const [isAddingPayment, setIsAddingPayment] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Brand profile
  const [settings, setSettings] = useState<BrandSettings>({
    brandName: "",
    contactName: "",
    websiteUrl: "",
    logoUrl: "",
    brandColors: { primary: "#3B82F6", secondary: "#06B6D4" },
  });

  // Color editing (separate from profile to allow independent save)
  const [colors, setColors] = useState({ primary: "#3B82F6", secondary: "#06B6D4" });

  // Payment methods
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [showAddPayment, setShowAddPayment] = useState(false);
  const [paymentForm, setPaymentForm] = useState<PaymentMethodForm>(buildEmptyPaymentForm());

  // Danger zone
  const [deleteConfirm, setDeleteConfirm] = useState("");

  // ── Fetch ───────────────────────────────────────────────────────────────

  const fetchSettings = useCallback(async () => {
    try {
      const res = await fetch("/api/brand/settings");
      if (!res.ok) throw new Error("Failed to fetch settings");
      const data: BrandSettings = await res.json();
      setSettings(data);
      setColors(data.brandColors ?? { primary: "#3B82F6", secondary: "#06B6D4" });
    } catch {
      toast.error("Failed to load brand settings");
    }
  }, []);

  const fetchPaymentMethods = useCallback(async () => {
    try {
      const res = await fetch("/api/brand/payment-methods");
      if (!res.ok) throw new Error("Failed to fetch payment methods");
      const data: PaymentMethod[] = await res.json();
      setPaymentMethods(data);
    } catch {
      toast.error("Failed to load payment methods");
    }
  }, []);

  useEffect(() => {
    Promise.all([fetchSettings(), fetchPaymentMethods()]).finally(() =>
      setIsLoading(false)
    );
  }, [fetchSettings, fetchPaymentMethods]);

  // ── Profile Handlers ──────────────────────────────────────────────────

  const handleSaveProfile = async () => {
    if (!settings.brandName.trim()) {
      toast.error("Brand name is required");
      return;
    }
    setIsSavingProfile(true);
    try {
      const res = await fetch("/api/brand/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brandName: settings.brandName.trim(),
          contactName: settings.contactName.trim(),
          websiteUrl: settings.websiteUrl.trim(),
          logoUrl: settings.logoUrl.trim(),
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(data.error ?? "Failed to save");
      }
      const updated: BrandSettings = await res.json();
      setSettings(updated);
      toast.success("Brand profile saved");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to save profile";
      toast.error(message);
    } finally {
      setIsSavingProfile(false);
    }
  };

  // ── Color Handlers ────────────────────────────────────────────────────

  const handleSaveColors = async () => {
    setIsSavingColors(true);
    try {
      const res = await fetch("/api/brand/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandColors: colors }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(data.error ?? "Failed to save");
      }
      const updated: BrandSettings = await res.json();
      setSettings(updated);
      setColors(updated.brandColors);
      toast.success("Brand colors saved");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to save colors";
      toast.error(message);
    } finally {
      setIsSavingColors(false);
    }
  };

  // ── Payment Handlers ──────────────────────────────────────────────────

  const handlePaymentTypeChange = (type: PaymentMethodType) => {
    setPaymentForm({ ...paymentForm, type, config: buildConfigForType(type) });
  };

  const handlePaymentConfigChange = (key: string, value: string) => {
    setPaymentForm({
      ...paymentForm,
      config: { ...paymentForm.config, [key]: value },
    });
  };

  const handleAddPaymentMethod = async () => {
    const fields = PAYMENT_CONFIG_FIELDS[paymentForm.type];
    const missingField = fields.find((f) => !paymentForm.config[f.key]?.trim());
    if (missingField) {
      toast.error(`${missingField.label} is required`);
      return;
    }

    setIsAddingPayment(true);
    try {
      const res = await fetch("/api/brand/payment-methods", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(paymentForm),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(data.error ?? "Failed to add payment method");
      }
      const created: PaymentMethod = await res.json();
      // If the new method is default, un-default others locally
      if (created.isDefault) {
        setPaymentMethods((prev) =>
          prev.map((m) => ({ ...m, isDefault: false })).concat(created)
        );
      } else {
        setPaymentMethods((prev) => [...prev, created]);
      }
      setPaymentForm(buildEmptyPaymentForm());
      setShowAddPayment(false);
      toast.success("Payment method added");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to add payment method";
      toast.error(message);
    } finally {
      setIsAddingPayment(false);
    }
  };

  const handleSetDefault = async (id: string) => {
    try {
      const res = await fetch(`/api/brand/payment-methods/${id}/default`, {
        method: "PATCH",
      });
      if (!res.ok) throw new Error("Failed to set default");
      setPaymentMethods((prev) =>
        prev.map((m) => ({ ...m, isDefault: m.id === id }))
      );
      toast.success("Default payment method updated");
    } catch {
      toast.error("Failed to set default payment method");
    }
  };

  const handleRemovePaymentMethod = async (id: string) => {
    if (!confirm("Remove this payment method?")) return;
    try {
      const res = await fetch(`/api/brand/payment-methods/${id}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Failed to remove");
      setPaymentMethods((prev) => prev.filter((m) => m.id !== id));
      toast.success("Payment method removed");
    } catch {
      toast.error("Failed to remove payment method");
    }
  };

  // ── Delete Account ────────────────────────────────────────────────────

  const handleDeleteAccount = async () => {
    if (deleteConfirm !== "DELETE") return;
    setIsDeleting(true);
    try {
      const res = await fetch("/api/brand/delete", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: "DELETE" }),
      });
      if (res.ok) {
        toast.success("Account deleted");
        signOut({ callbackUrl: "/" });
      } else {
        const data = await res.json().catch(() => ({ error: "Failed to delete" }));
        toast.error(data.error ?? "Failed to delete account");
      }
    } catch {
      toast.error("Failed to delete account");
    } finally {
      setIsDeleting(false);
    }
  };

  // ── Loading State ─────────────────────────────────────────────────────

  if (isLoading) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  // ── Render ────────────────────────────────────────────────────────────

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500 max-w-3xl">
      {/* Header */}
      <div>
        <h1 className="text-3xl font-bold text-black dark:text-white">
          Brand Settings
        </h1>
        <p className="mt-2 text-themed-muted">
          Manage your brand profile, colors, and payment methods.
        </p>
      </div>

      {/* ── Brand Profile ──────────────────────────────────────────── */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-blue-500/10 border border-themed text-blue-500 dark:text-blue-400">
            <Building2 className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-themed">Brand Profile</h2>
        </div>

        <div className="space-y-4">
          {/* Brand Name */}
          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">
              Brand Name
            </label>
            <Input
              icon={Building2}
              value={settings.brandName}
              onChange={(e) =>
                setSettings({ ...settings, brandName: e.target.value })
              }
              placeholder="Acme Corp"
            />
          </div>

          {/* Contact Name */}
          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">
              Contact Name
            </label>
            <Input
              icon={User}
              value={settings.contactName}
              onChange={(e) =>
                setSettings({ ...settings, contactName: e.target.value })
              }
              placeholder="Jane Doe"
            />
          </div>

          {/* Website URL */}
          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">
              Website URL
            </label>
            <Input
              icon={Globe}
              value={settings.websiteUrl}
              onChange={(e) =>
                setSettings({ ...settings, websiteUrl: e.target.value })
              }
              placeholder="https://example.com"
            />
          </div>

          {/* Logo URL + Preview */}
          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">
              Logo URL
            </label>
            <div className="flex gap-4 items-start">
              <div className="flex-1">
                <Input
                  icon={Image}
                  value={settings.logoUrl}
                  onChange={(e) =>
                    setSettings({ ...settings, logoUrl: e.target.value })
                  }
                  placeholder="https://example.com/logo.png"
                />
              </div>
              {settings.logoUrl && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.8 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className="shrink-0 h-12 w-12 rounded-xl border border-themed overflow-hidden bg-white/5"
                >
                  <img
                    src={settings.logoUrl}
                    alt="Logo preview"
                    className="h-full w-full object-contain"
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.display = "none";
                    }}
                  />
                </motion.div>
              )}
            </div>
          </div>

          <div className="pt-2">
            <Button
              variant="primary"
              size="sm"
              onClick={handleSaveProfile}
              isLoading={isSavingProfile}
              disabled={!settings.brandName.trim()}
            >
              <Save className="h-4 w-4 mr-1.5" />
              Save Profile
            </Button>
          </div>
        </div>
      </GlassCard>

      {/* ── Brand Colors ───────────────────────────────────────────── */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-cyan-500/10 border border-themed text-cyan-500 dark:text-cyan-400">
            <Palette className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-themed">Brand Colors</h2>
        </div>

        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Primary Color */}
            <div>
              <label className="text-sm text-themed-muted mb-1.5 block">
                Primary Color
              </label>
              <div className="flex items-center gap-3">
                <div className="relative">
                  <input
                    type="color"
                    value={colors.primary}
                    onChange={(e) =>
                      setColors({ ...colors, primary: e.target.value })
                    }
                    className="h-12 w-12 cursor-pointer rounded-xl border border-themed bg-transparent p-1"
                  />
                </div>
                <Input
                  value={colors.primary}
                  onChange={(e) =>
                    setColors({ ...colors, primary: e.target.value })
                  }
                  placeholder="#3B82F6"
                  className="font-mono text-sm"
                />
              </div>
            </div>

            {/* Secondary Color */}
            <div>
              <label className="text-sm text-themed-muted mb-1.5 block">
                Secondary Color
              </label>
              <div className="flex items-center gap-3">
                <div className="relative">
                  <input
                    type="color"
                    value={colors.secondary}
                    onChange={(e) =>
                      setColors({ ...colors, secondary: e.target.value })
                    }
                    className="h-12 w-12 cursor-pointer rounded-xl border border-themed bg-transparent p-1"
                  />
                </div>
                <Input
                  value={colors.secondary}
                  onChange={(e) =>
                    setColors({ ...colors, secondary: e.target.value })
                  }
                  placeholder="#06B6D4"
                  className="font-mono text-sm"
                />
              </div>
            </div>
          </div>

          {/* Live Preview */}
          <div>
            <label className="text-sm text-themed-muted mb-2 block">
              Preview
            </label>
            <div className="flex items-center gap-4 p-4 rounded-xl bg-black/5 dark:bg-white/5 border border-themed">
              <div
                className="h-10 w-10 rounded-lg shadow-md border border-white/20"
                style={{ backgroundColor: colors.primary }}
              />
              <div
                className="h-10 w-10 rounded-lg shadow-md border border-white/20"
                style={{ backgroundColor: colors.secondary }}
              />
              <div
                className="h-10 flex-1 rounded-lg shadow-md border border-white/20"
                style={{
                  background: `linear-gradient(135deg, ${colors.primary}, ${colors.secondary})`,
                }}
              />
            </div>
          </div>

          <div className="pt-1">
            <Button
              variant="primary"
              size="sm"
              onClick={handleSaveColors}
              isLoading={isSavingColors}
            >
              <Save className="h-4 w-4 mr-1.5" />
              Save Colors
            </Button>
          </div>
        </div>
      </GlassCard>

      {/* ── Payment Methods ────────────────────────────────────────── */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-themed text-emerald-500 dark:text-emerald-400">
            <CreditCard className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-themed">Payment Methods</h2>
        </div>

        {/* Existing Methods */}
        {paymentMethods.length === 0 ? (
          <p className="text-sm text-themed-dim mb-4">
            No payment methods configured yet.
          </p>
        ) : (
          <div className="space-y-3 mb-4">
            {paymentMethods.map((method) => (
              <motion.div
                key={method.id}
                layout
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className="flex items-center justify-between p-4 rounded-xl bg-black/5 dark:bg-white/5 border border-themed"
              >
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-lg bg-emerald-500/10 text-emerald-500 dark:text-emerald-400">
                    <CreditCard className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-themed">
                        {PAYMENT_TYPE_LABELS[method.type]}
                      </span>
                      {method.isDefault && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-500 dark:text-blue-400 border border-blue-500/20">
                          <Star className="h-2.5 w-2.5" />
                          Default
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-themed-dim mt-0.5">
                      {Object.values(method.config)
                        .filter(Boolean)
                        .map((v) =>
                          v.length > 20 ? `${v.slice(0, 8)}...${v.slice(-4)}` : v
                        )
                        .join(" / ")}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {!method.isDefault && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 px-3 text-xs"
                      onClick={() => handleSetDefault(method.id)}
                    >
                      <Check className="h-3 w-3 mr-1" />
                      Set Default
                    </Button>
                  )}
                  <Button
                    variant="danger"
                    size="sm"
                    className="h-8 px-3 text-xs"
                    onClick={() => handleRemovePaymentMethod(method.id)}
                  >
                    <X className="h-3 w-3 mr-1" />
                    Remove
                  </Button>
                </div>
              </motion.div>
            ))}
          </div>
        )}

        {/* Add Payment Method Toggle */}
        <button
          onClick={() => setShowAddPayment(!showAddPayment)}
          className="flex items-center gap-2 text-sm font-medium text-blue-500 dark:text-blue-400 hover:text-blue-600 dark:hover:text-blue-300 transition-colors"
        >
          {showAddPayment ? (
            <ChevronUp className="h-4 w-4" />
          ) : (
            <Plus className="h-4 w-4" />
          )}
          {showAddPayment ? "Cancel" : "Add Payment Method"}
        </button>

        {/* Add Payment Method Form */}
        <AnimatePresence>
          {showAddPayment && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden"
            >
              <div className="mt-4 p-4 rounded-xl bg-black/5 dark:bg-white/5 border border-themed space-y-4">
                {/* Type Selector */}
                <div>
                  <label className="text-sm text-themed-muted mb-1.5 block">
                    Payment Type
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {(
                      Object.keys(PAYMENT_TYPE_LABELS) as PaymentMethodType[]
                    ).map((type) => (
                      <button
                        key={type}
                        onClick={() => handlePaymentTypeChange(type)}
                        className={`px-3 py-2.5 text-sm font-medium rounded-xl border transition-all ${
                          paymentForm.type === type
                            ? "bg-blue-500/10 border-blue-500/40 text-blue-500 dark:text-blue-400"
                            : "border-themed text-themed-muted hover:text-themed hover:bg-black/5 dark:hover:bg-white/5"
                        }`}
                      >
                        {PAYMENT_TYPE_LABELS[type]}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Dynamic Config Fields */}
                {PAYMENT_CONFIG_FIELDS[paymentForm.type].map((field) => (
                  <div key={field.key}>
                    <label className="text-sm text-themed-muted mb-1.5 block">
                      {field.label}
                    </label>
                    <Input
                      type={field.type ?? "text"}
                      value={paymentForm.config[field.key] ?? ""}
                      onChange={(e) =>
                        handlePaymentConfigChange(field.key, e.target.value)
                      }
                      placeholder={field.placeholder}
                    />
                  </div>
                ))}

                {/* Set as Default */}
                <label className="flex items-center gap-3 cursor-pointer select-none">
                  <div className="relative">
                    <input
                      type="checkbox"
                      checked={paymentForm.isDefault}
                      onChange={(e) =>
                        setPaymentForm({
                          ...paymentForm,
                          isDefault: e.target.checked,
                        })
                      }
                      className="sr-only peer"
                    />
                    <div className="h-5 w-5 rounded-md border border-themed bg-black/5 dark:bg-white/5 peer-checked:bg-blue-500 peer-checked:border-blue-500 transition-colors flex items-center justify-center">
                      {paymentForm.isDefault && (
                        <Check className="h-3 w-3 text-white" />
                      )}
                    </div>
                  </div>
                  <span className="text-sm text-themed-muted">
                    Set as default payment method
                  </span>
                </label>

                {/* Submit */}
                <div className="pt-1">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={handleAddPaymentMethod}
                    isLoading={isAddingPayment}
                  >
                    <Plus className="h-4 w-4 mr-1.5" />
                    Add Payment Method
                  </Button>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </GlassCard>

      {/* ── Danger Zone ────────────────────────────────────────────── */}
      <GlassCard className="border-red-500/20">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-500 dark:text-red-400">
            <Shield className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-red-500 dark:text-red-300/90">
            Danger Zone
          </h2>
        </div>

        <p className="text-sm text-themed-muted mb-4">
          Permanently delete your brand account and all associated data including
          campaigns, payment history, and creator relationships. This action cannot
          be undone.
        </p>

        <div className="flex gap-3">
          <Input
            value={deleteConfirm}
            onChange={(e) => setDeleteConfirm(e.target.value)}
            placeholder='Type "DELETE" to confirm'
          />
          <Button
            variant="danger"
            size="sm"
            className="shrink-0 h-12"
            onClick={handleDeleteAccount}
            isLoading={isDeleting}
            disabled={deleteConfirm !== "DELETE"}
          >
            <Trash2 className="h-4 w-4 mr-1.5" />
            Delete Account
          </Button>
        </div>
      </GlassCard>
    </div>
  );
}
