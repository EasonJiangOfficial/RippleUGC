"use client";

import { useState, useCallback } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import {
  Building2,
  Globe,
  Image,
  Palette,
  DollarSign,
  CreditCard,
  Users,
  Plus,
  Trash2,
  AlertCircle,
  Check,
  Copy,
  ChevronLeft,
  ChevronRight,
  Link as LinkIcon,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface BrandProfile {
  companyName: string;
  websiteUrl: string;
  logoUrl: string;
}

interface BrandColors {
  primary: string;
  secondary: string;
}

interface ViewTierBonus {
  id: string;
  viewsThreshold: number;
  bonusAmount: number;
}

interface PaymentStructure {
  basePayPerVideo: number;
  viewTierBonuses: readonly ViewTierBonus[];
}

type PaymentMethodType = "PAYPAL" | "WISE" | "GUSTO" | "WIRE";

interface PaypalConfig {
  email: string;
}

interface WiseConfig {
  email: string;
  apiKey: string;
}

interface GustoConfig {
  apiKey: string;
  companyId: string;
}

interface WireConfig {
  bankName: string;
  accountNumber: string;
  routingNumber: string;
}

type PaymentConfig = PaypalConfig | WiseConfig | GustoConfig | WireConfig;

interface PaymentMethod {
  type: PaymentMethodType;
  config: PaymentConfig;
}

interface InviteData {
  emails: string;
  inviteLink: string;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const STEPS = [
  { label: "Profile", icon: Building2 },
  { label: "Colors", icon: Palette },
  { label: "Payment Terms", icon: DollarSign },
  { label: "Payment Method", icon: CreditCard },
  { label: "Invite Creators", icon: Users },
] as const;

const PAYMENT_METHOD_OPTIONS: readonly {
  type: PaymentMethodType;
  label: string;
  description: string;
}[] = [
  { type: "PAYPAL", label: "PayPal", description: "Pay via PayPal email" },
  { type: "WISE", label: "Wise", description: "Global transfers via Wise" },
  { type: "GUSTO", label: "Gusto", description: "Payroll via Gusto" },
  { type: "WIRE", label: "Wire Transfer", description: "Direct bank wire" },
] as const;

const INITIAL_PROFILE: BrandProfile = {
  companyName: "",
  websiteUrl: "",
  logoUrl: "",
};

const INITIAL_COLORS: BrandColors = {
  primary: "#7c3aed",
  secondary: "#3b82f6",
};

const INITIAL_PAYMENT_STRUCTURE: PaymentStructure = {
  basePayPerVideo: 0,
  viewTierBonuses: [
    { id: crypto.randomUUID(), viewsThreshold: 10000, bonusAmount: 50 },
  ],
};

const INITIAL_PAYMENT_METHOD: PaymentMethod = {
  type: "PAYPAL",
  config: { email: "" } as PaypalConfig,
};

const INITIAL_INVITE: InviteData = {
  emails: "",
  inviteLink: "",
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createDefaultConfig(type: PaymentMethodType): PaymentConfig {
  switch (type) {
    case "PAYPAL":
      return { email: "" };
    case "WISE":
      return { email: "", apiKey: "" };
    case "GUSTO":
      return { apiKey: "", companyId: "" };
    case "WIRE":
      return { bankName: "", accountNumber: "", routingNumber: "" };
  }
}

function generateId(): string {
  return crypto.randomUUID();
}

// ---------------------------------------------------------------------------
// Step Indicator
// ---------------------------------------------------------------------------

function StepIndicator({
  currentStep,
  totalSteps,
}: {
  currentStep: number;
  totalSteps: number;
}) {
  return (
    <div className="flex items-center justify-center gap-2 mb-8">
      {Array.from({ length: totalSteps }, (_, i) => {
        const step = STEPS[i];
        const Icon = step.icon;
        const isActive = i === currentStep;
        const isCompleted = i < currentStep;

        return (
          <div key={step.label} className="flex items-center gap-2">
            {i > 0 && (
              <div
                className={`h-px w-6 sm:w-10 transition-colors duration-300 ${
                  isCompleted
                    ? "bg-blue-600"
                    : "bg-white/10"
                }`}
              />
            )}
            <div className="flex flex-col items-center gap-1.5">
              <div
                className={`flex items-center justify-center w-9 h-9 rounded-full border transition-all duration-300 ${
                  isActive
                    ? "border-blue-600 bg-blue-600/20 text-blue-400 shadow-[0_0_12px_rgba(37,99,235,0.3)]"
                    : isCompleted
                    ? "border-blue-600 bg-blue-600 text-white"
                    : "border-white/10 bg-white/5 text-themed-muted"
                }`}
              >
                {isCompleted ? <Check size={16} /> : <Icon size={16} />}
              </div>
              <span
                className={`text-[10px] font-medium hidden sm:block ${
                  isActive
                    ? "text-blue-400"
                    : isCompleted
                    ? "text-blue-300"
                    : "text-themed-muted"
                }`}
              >
                {step.label}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step Components
// ---------------------------------------------------------------------------

function StepBrandProfile({
  profile,
  onChange,
}: {
  profile: BrandProfile;
  onChange: (updated: BrandProfile) => void;
}) {
  return (
    <div className="space-y-5">
      <div className="text-center mb-6">
        <h2 className="text-2xl font-bold text-themed">Brand Profile</h2>
        <p className="text-themed-muted text-sm mt-1">
          Tell us about your company
        </p>
      </div>

      <Input
        placeholder="Company Name"
        icon={Building2}
        value={profile.companyName}
        onChange={(e) =>
          onChange({ ...profile, companyName: e.target.value })
        }
        required
      />
      <Input
        type="url"
        placeholder="Website URL (https://...)"
        icon={Globe}
        value={profile.websiteUrl}
        onChange={(e) =>
          onChange({ ...profile, websiteUrl: e.target.value })
        }
      />
      <Input
        type="url"
        placeholder="Logo URL (https://...)"
        icon={Image}
        value={profile.logoUrl}
        onChange={(e) =>
          onChange({ ...profile, logoUrl: e.target.value })
        }
      />

      {profile.logoUrl && (
        <div className="flex justify-center">
          <div className="w-20 h-20 rounded-xl border border-themed overflow-hidden bg-white/5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={profile.logoUrl}
              alt="Brand logo preview"
              className="w-full h-full object-contain"
              onError={(e) => {
                (e.target as HTMLImageElement).style.display = "none";
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function StepBrandColors({
  colors,
  onChange,
}: {
  colors: BrandColors;
  onChange: (updated: BrandColors) => void;
}) {
  return (
    <div className="space-y-5">
      <div className="text-center mb-6">
        <h2 className="text-2xl font-bold text-themed">Brand Colors</h2>
        <p className="text-themed-muted text-sm mt-1">
          Set your brand&apos;s visual identity
        </p>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <label className="text-sm font-medium text-themed-muted">
            Primary Color
          </label>
          <div className="flex items-center gap-3">
            <input
              type="color"
              value={colors.primary}
              onChange={(e) =>
                onChange({ ...colors, primary: e.target.value })
              }
              className="w-12 h-12 rounded-lg border border-themed cursor-pointer bg-transparent"
            />
            <Input
              value={colors.primary}
              onChange={(e) =>
                onChange({ ...colors, primary: e.target.value })
              }
              className="font-mono text-sm"
            />
          </div>
        </div>

        <div className="space-y-2">
          <label className="text-sm font-medium text-themed-muted">
            Secondary Color
          </label>
          <div className="flex items-center gap-3">
            <input
              type="color"
              value={colors.secondary}
              onChange={(e) =>
                onChange({ ...colors, secondary: e.target.value })
              }
              className="w-12 h-12 rounded-lg border border-themed cursor-pointer bg-transparent"
            />
            <Input
              value={colors.secondary}
              onChange={(e) =>
                onChange({ ...colors, secondary: e.target.value })
              }
              className="font-mono text-sm"
            />
          </div>
        </div>
      </div>

      {/* Live preview */}
      <div className="mt-6 p-6 rounded-xl border border-themed bg-white/5">
        <p className="text-xs font-medium text-themed-muted mb-3 uppercase tracking-wider">
          Preview
        </p>
        <div className="space-y-3">
          <div
            className="h-10 rounded-lg flex items-center justify-center text-white text-sm font-semibold"
            style={{ backgroundColor: colors.primary }}
          >
            Primary Button
          </div>
          <div
            className="h-10 rounded-lg flex items-center justify-center text-white text-sm font-semibold"
            style={{ backgroundColor: colors.secondary }}
          >
            Secondary Button
          </div>
          <div
            className="h-3 rounded-full"
            style={{
              background: `linear-gradient(to right, ${colors.primary}, ${colors.secondary})`,
            }}
          />
        </div>
      </div>
    </div>
  );
}

function StepPaymentStructure({
  structure,
  onChange,
}: {
  structure: PaymentStructure;
  onChange: (updated: PaymentStructure) => void;
}) {
  const addTier = () => {
    const newTier: ViewTierBonus = {
      id: generateId(),
      viewsThreshold: 0,
      bonusAmount: 0,
    };
    onChange({
      ...structure,
      viewTierBonuses: [...structure.viewTierBonuses, newTier],
    });
  };

  const removeTier = (id: string) => {
    onChange({
      ...structure,
      viewTierBonuses: structure.viewTierBonuses.filter((t) => t.id !== id),
    });
  };

  const updateTier = (
    id: string,
    field: "viewsThreshold" | "bonusAmount",
    value: number
  ) => {
    onChange({
      ...structure,
      viewTierBonuses: structure.viewTierBonuses.map((t) =>
        t.id === id ? { ...t, [field]: value } : t
      ),
    });
  };

  return (
    <div className="space-y-5">
      <div className="text-center mb-6">
        <h2 className="text-2xl font-bold text-themed">Payment Structure</h2>
        <p className="text-themed-muted text-sm mt-1">
          Set default pay rates for campaigns
        </p>
      </div>

      <div className="space-y-2">
        <label className="text-sm font-medium text-themed-muted">
          Base Pay Per Video
        </label>
        <div className="relative">
          <span className="absolute left-4 top-1/2 -translate-y-1/2 text-themed-muted font-medium">
            $
          </span>
          <Input
            type="number"
            min={0}
            step={1}
            placeholder="100"
            value={structure.basePayPerVideo || ""}
            onChange={(e) =>
              onChange({
                ...structure,
                basePayPerVideo: Number(e.target.value),
              })
            }
            className="pl-8"
          />
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <label className="text-sm font-medium text-themed-muted">
            View Tier Bonuses
          </label>
          <button
            type="button"
            onClick={addTier}
            className="flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 transition-colors font-medium"
          >
            <Plus size={14} /> Add Tier
          </button>
        </div>

        <div className="space-y-2">
          {structure.viewTierBonuses.map((tier) => (
            <div
              key={tier.id}
              className="flex items-center gap-2 p-3 rounded-xl border border-themed bg-white/5"
            >
              <div className="flex-1 space-y-1">
                <label className="text-[10px] uppercase tracking-wider text-themed-muted">
                  Views
                </label>
                <Input
                  type="number"
                  min={0}
                  step={1000}
                  placeholder="10,000"
                  value={tier.viewsThreshold || ""}
                  onChange={(e) =>
                    updateTier(
                      tier.id,
                      "viewsThreshold",
                      Number(e.target.value)
                    )
                  }
                />
              </div>
              <div className="flex-1 space-y-1">
                <label className="text-[10px] uppercase tracking-wider text-themed-muted">
                  Bonus ($)
                </label>
                <Input
                  type="number"
                  min={0}
                  step={5}
                  placeholder="50"
                  value={tier.bonusAmount || ""}
                  onChange={(e) =>
                    updateTier(
                      tier.id,
                      "bonusAmount",
                      Number(e.target.value)
                    )
                  }
                />
              </div>
              <button
                type="button"
                onClick={() => removeTier(tier.id)}
                className="mt-4 p-2 text-red-400 hover:text-red-300 hover:bg-red-500/10 rounded-lg transition-colors"
                aria-label="Remove tier"
              >
                <Trash2 size={16} />
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="p-3 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-300 text-xs">
        These defaults will be applied to new campaigns. You can customize per
        campaign.
      </div>
    </div>
  );
}

function StepPaymentMethod({
  method,
  onChange,
}: {
  method: PaymentMethod;
  onChange: (updated: PaymentMethod) => void;
}) {
  const handleTypeChange = (type: PaymentMethodType) => {
    onChange({
      type,
      config: createDefaultConfig(type),
    });
  };

  const updateConfig = (field: string, value: string) => {
    onChange({
      ...method,
      config: { ...method.config, [field]: value },
    });
  };

  return (
    <div className="space-y-5">
      <div className="text-center mb-6">
        <h2 className="text-2xl font-bold text-themed">Payment Method</h2>
        <p className="text-themed-muted text-sm mt-1">
          How you&apos;ll pay creators
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {PAYMENT_METHOD_OPTIONS.map((option) => (
          <button
            key={option.type}
            type="button"
            onClick={() => handleTypeChange(option.type)}
            className={`flex flex-col items-center gap-1.5 p-4 rounded-xl border transition-all duration-200 ${
              method.type === option.type
                ? "border-blue-600 bg-blue-600/10 text-blue-400 shadow-[0_0_12px_rgba(37,99,235,0.15)]"
                : "border-themed bg-white/5 text-themed-muted hover:border-blue-600/50"
            }`}
          >
            <CreditCard size={20} />
            <span className="text-sm font-semibold">{option.label}</span>
            <span className="text-[10px] opacity-70">{option.description}</span>
          </button>
        ))}
      </div>

      <div className="space-y-4 mt-4">
        {method.type === "PAYPAL" && (
          <Input
            type="email"
            placeholder="PayPal email address"
            value={(method.config as PaypalConfig).email}
            onChange={(e) => updateConfig("email", e.target.value)}
            required
          />
        )}

        {method.type === "WISE" && (
          <>
            <Input
              type="email"
              placeholder="Wise email address"
              value={(method.config as WiseConfig).email}
              onChange={(e) => updateConfig("email", e.target.value)}
              required
            />
            <Input
              type="password"
              placeholder="Wise API Key"
              value={(method.config as WiseConfig).apiKey}
              onChange={(e) => updateConfig("apiKey", e.target.value)}
              required
            />
          </>
        )}

        {method.type === "GUSTO" && (
          <>
            <Input
              type="password"
              placeholder="Gusto API Key"
              value={(method.config as GustoConfig).apiKey}
              onChange={(e) => updateConfig("apiKey", e.target.value)}
              required
            />
            <Input
              placeholder="Gusto Company ID"
              value={(method.config as GustoConfig).companyId}
              onChange={(e) => updateConfig("companyId", e.target.value)}
              required
            />
          </>
        )}

        {method.type === "WIRE" && (
          <>
            <Input
              placeholder="Bank Name"
              value={(method.config as WireConfig).bankName}
              onChange={(e) => updateConfig("bankName", e.target.value)}
              required
            />
            <Input
              placeholder="Account Number"
              value={(method.config as WireConfig).accountNumber}
              onChange={(e) => updateConfig("accountNumber", e.target.value)}
              required
            />
            <Input
              placeholder="Routing Number"
              value={(method.config as WireConfig).routingNumber}
              onChange={(e) => updateConfig("routingNumber", e.target.value)}
              required
            />
          </>
        )}
      </div>
    </div>
  );
}

function StepInviteCreators({
  invite,
  onChange,
  onGenerateLink,
  isGeneratingLink,
  linkCopied,
  onCopyLink,
}: {
  invite: InviteData;
  onChange: (updated: InviteData) => void;
  onGenerateLink: () => void;
  isGeneratingLink: boolean;
  linkCopied: boolean;
  onCopyLink: () => void;
}) {
  return (
    <div className="space-y-5">
      <div className="text-center mb-6">
        <h2 className="text-2xl font-bold text-themed">Invite Creators</h2>
        <p className="text-themed-muted text-sm mt-1">
          Bring your creators onto the platform
        </p>
      </div>

      <div className="space-y-2">
        <label className="text-sm font-medium text-themed-muted">
          Email Addresses
        </label>
        <textarea
          placeholder="creator1@email.com, creator2@email.com, ..."
          value={invite.emails}
          onChange={(e) => onChange({ ...invite, emails: e.target.value })}
          rows={4}
          className="glass-input w-full px-4 py-3 text-sm resize-none"
        />
        <p className="text-[10px] text-themed-muted">
          Separate multiple emails with commas
        </p>
      </div>

      <div className="border-t border-themed pt-4 space-y-3">
        <p className="text-sm font-medium text-themed-muted">
          Or share an invite link
        </p>

        {invite.inviteLink ? (
          <div className="flex items-center gap-2">
            <div className="flex-1 p-3 rounded-xl border border-themed bg-white/5 text-sm text-themed truncate font-mono">
              {invite.inviteLink}
            </div>
            <Button
              variant="secondary"
              size="icon"
              onClick={onCopyLink}
              aria-label="Copy invite link"
            >
              {linkCopied ? <Check size={18} /> : <Copy size={18} />}
            </Button>
          </div>
        ) : (
          <Button
            variant="secondary"
            onClick={onGenerateLink}
            isLoading={isGeneratingLink}
            className="w-full"
          >
            <LinkIcon size={16} className="mr-2" />
            Generate Invite Link
          </Button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main Page Component
// ---------------------------------------------------------------------------

export default function BrandOnboardingPage() {
  const { data: session } = useSession();
  const router = useRouter();

  // Step state
  const [currentStep, setCurrentStep] = useState(0);

  // Form data (immutable updates)
  const [profile, setProfile] = useState<BrandProfile>(INITIAL_PROFILE);
  const [colors, setColors] = useState<BrandColors>(INITIAL_COLORS);
  const [paymentStructure, setPaymentStructure] = useState<PaymentStructure>(
    INITIAL_PAYMENT_STRUCTURE
  );
  const [paymentMethod, setPaymentMethod] =
    useState<PaymentMethod>(INITIAL_PAYMENT_METHOD);
  const [invite, setInvite] = useState<InviteData>(INITIAL_INVITE);

  // UI state
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isGeneratingLink, setIsGeneratingLink] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [campaignId, setCampaignId] = useState<string | null>(null);

  // Direction for animation
  const [direction, setDirection] = useState<1 | -1>(1);

  // ---------------------------------------------------------------------------
  // Validation
  // ---------------------------------------------------------------------------

  const validateCurrentStep = useCallback((): string | null => {
    switch (currentStep) {
      case 0:
        if (!profile.companyName.trim()) return "Company name is required.";
        return null;
      case 1:
        return null; // colors always have defaults
      case 2:
        if (paymentStructure.basePayPerVideo <= 0)
          return "Base pay must be greater than zero.";
        return null;
      case 3: {
        const cfg = paymentMethod.config;
        if (paymentMethod.type === "PAYPAL" && !(cfg as PaypalConfig).email)
          return "PayPal email is required.";
        if (
          paymentMethod.type === "WISE" &&
          (!(cfg as WiseConfig).email || !(cfg as WiseConfig).apiKey)
        )
          return "Wise email and API key are required.";
        if (
          paymentMethod.type === "GUSTO" &&
          (!(cfg as GustoConfig).apiKey || !(cfg as GustoConfig).companyId)
        )
          return "Gusto API key and company ID are required.";
        if (
          paymentMethod.type === "WIRE" &&
          (!(cfg as WireConfig).bankName ||
            !(cfg as WireConfig).accountNumber ||
            !(cfg as WireConfig).routingNumber)
        )
          return "All wire transfer fields are required.";
        return null;
      }
      case 4:
        return null; // invite is optional
      default:
        return null;
    }
  }, [currentStep, profile, paymentStructure, paymentMethod]);

  // ---------------------------------------------------------------------------
  // API helpers
  // ---------------------------------------------------------------------------

  const saveBrandSettings = async () => {
    const res = await fetch("/api/brand/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        companyName: profile.companyName,
        websiteUrl: profile.websiteUrl,
        logoUrl: profile.logoUrl,
        primaryColor: colors.primary,
        secondaryColor: colors.secondary,
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "Failed to save brand settings.");
    }
  };

  const savePaymentMethod = async () => {
    // Send raw config to the API — the server will encrypt it before storing
    const res = await fetch("/api/brand/payment-methods", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: paymentMethod.type,
        config: paymentMethod.config,
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "Failed to save payment method.");
    }
  };

  const createCampaignWithDefaults = async (): Promise<string> => {
    const res = await fetch("/api/brand/campaigns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `${profile.companyName} - First Campaign`,
        basePayPerVideo: paymentStructure.basePayPerVideo,
        viewTierBonuses: paymentStructure.viewTierBonuses.map((t) => ({
          viewsThreshold: t.viewsThreshold,
          bonusAmount: t.bonusAmount,
        })),
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "Failed to create campaign.");
    }
    const data = await res.json();
    return data.id;
  };

  const inviteCreators = async (cId: string) => {
    const emailList = invite.emails
      .split(",")
      .map((e) => e.trim())
      .filter(Boolean);
    if (emailList.length === 0) return;

    const res = await fetch(`/api/brand/campaigns/${cId}/invite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ emails: emailList }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "Failed to send invitations.");
    }
  };

  // ---------------------------------------------------------------------------
  // Navigation handlers
  // ---------------------------------------------------------------------------

  const handleNext = async () => {
    setError("");
    const validationError = validateCurrentStep();
    if (validationError) {
      setError(validationError);
      return;
    }

    setIsLoading(true);

    try {
      // Save data at key transition points
      if (currentStep === 1) {
        // After colors step, save brand profile + colors
        await saveBrandSettings();
      }

      if (currentStep === 3) {
        // After payment method step, save payment method + create campaign
        await savePaymentMethod();
        const cId = await createCampaignWithDefaults();
        setCampaignId(cId);
      }

      setDirection(1);
      setCurrentStep((prev) => prev + 1);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "An unexpected error occurred.";
      setError(message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleBack = () => {
    setError("");
    setDirection(-1);
    setCurrentStep((prev) => prev - 1);
  };

  const handleComplete = async () => {
    setError("");
    setIsLoading(true);

    try {
      if (campaignId) {
        await inviteCreators(campaignId);
      }
      router.push("/brand/dashboard");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "An unexpected error occurred.";
      setError(message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSkipAndComplete = () => {
    router.push("/brand/dashboard");
  };

  const handleGenerateLink = async () => {
    setIsGeneratingLink(true);
    try {
      // Generate a client-side invite link for now
      const userId = (session?.user as { id?: string })?.id ?? "unknown";
      const link = `${window.location.origin}/invite/brand/${userId}`;
      setInvite((prev) => ({ ...prev, inviteLink: link }));
    } catch {
      setError("Failed to generate invite link.");
    } finally {
      setIsGeneratingLink(false);
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(invite.inviteLink);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    } catch {
      // Fallback: select text approach — not critical
    }
  };

  // ---------------------------------------------------------------------------
  // Animation variants
  // ---------------------------------------------------------------------------

  const slideVariants = {
    enter: (d: number) => ({
      x: d > 0 ? 80 : -80,
      opacity: 0,
    }),
    center: {
      x: 0,
      opacity: 1,
    },
    exit: (d: number) => ({
      x: d > 0 ? -80 : 80,
      opacity: 0,
    }),
  };

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div className="min-h-screen flex items-center justify-center p-4 relative overflow-hidden bg-gray-50 dark:bg-[var(--background)]">
      {/* Animated background blobs */}
      <div className="absolute top-1/4 right-1/4 w-96 h-96 bg-blue-700/40 rounded-full filter blur-[100px] animate-blob" />
      <div className="absolute bottom-1/3 left-1/4 w-96 h-96 bg-blue-600/40 rounded-full filter blur-[100px] animate-blob animation-delay-2000" />
      <div className="absolute top-1/2 left-1/2 w-96 h-96 bg-indigo-600/30 rounded-full filter blur-[100px] animate-blob animation-delay-4000" />

      <div className="w-full max-w-lg relative z-10">
        {/* Header */}
        <div className="text-center mb-4">
          <h1 className="text-3xl font-extrabold text-themed tracking-tight">
            Welcome,{" "}
            <span className="text-black dark:text-white">
              {session?.user?.name || "Brand"}
            </span>
          </h1>
          <p className="text-themed-muted text-sm mt-1">
            Let&apos;s set up your brand in a few steps
          </p>
        </div>

        {/* Step indicator */}
        <StepIndicator currentStep={currentStep} totalSteps={STEPS.length} />

        {/* Main card */}
        <GlassCard glowColor="accent" className="p-8">
          {/* Error banner */}
          <AnimatePresence mode="wait">
            {error && (
              <motion.div
                initial={{ opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                className="mb-5 p-3 bg-red-500/10 border border-red-500/20 rounded-xl flex items-center gap-2 text-red-400 text-sm"
              >
                <AlertCircle size={16} className="flex-shrink-0" />
                <p>{error}</p>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Step content with animation */}
          <AnimatePresence mode="wait" custom={direction}>
            <motion.div
              key={currentStep}
              custom={direction}
              variants={slideVariants}
              initial="enter"
              animate="center"
              exit="exit"
              transition={{ duration: 0.25, ease: "easeInOut" }}
            >
              {currentStep === 0 && (
                <StepBrandProfile profile={profile} onChange={setProfile} />
              )}
              {currentStep === 1 && (
                <StepBrandColors colors={colors} onChange={setColors} />
              )}
              {currentStep === 2 && (
                <StepPaymentStructure
                  structure={paymentStructure}
                  onChange={setPaymentStructure}
                />
              )}
              {currentStep === 3 && (
                <StepPaymentMethod
                  method={paymentMethod}
                  onChange={setPaymentMethod}
                />
              )}
              {currentStep === 4 && (
                <StepInviteCreators
                  invite={invite}
                  onChange={setInvite}
                  onGenerateLink={handleGenerateLink}
                  isGeneratingLink={isGeneratingLink}
                  linkCopied={linkCopied}
                  onCopyLink={handleCopyLink}
                />
              )}
            </motion.div>
          </AnimatePresence>

          {/* Navigation buttons */}
          <div className="flex items-center justify-between mt-8 pt-6 border-t border-themed">
            {currentStep > 0 ? (
              <Button variant="ghost" onClick={handleBack} disabled={isLoading}>
                <ChevronLeft size={16} className="mr-1" />
                Back
              </Button>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-3">
              {currentStep === 4 && (
                <Button
                  variant="ghost"
                  onClick={handleSkipAndComplete}
                  disabled={isLoading}
                >
                  Skip for now
                </Button>
              )}

              {currentStep < STEPS.length - 1 ? (
                <Button
                  variant="primary"
                  onClick={handleNext}
                  isLoading={isLoading}
                >
                  Next
                  <ChevronRight size={16} className="ml-1" />
                </Button>
              ) : (
                <Button
                  variant="primary"
                  onClick={handleComplete}
                  isLoading={isLoading}
                >
                  Complete Setup
                </Button>
              )}
            </div>
          </div>
        </GlassCard>

        {/* Step count */}
        <p className="text-center text-themed-muted text-xs mt-4">
          Step {currentStep + 1} of {STEPS.length}
        </p>
      </div>
    </div>
  );
}
