"use client";

/**
 * WiseOnboardingWizard — guided, multi-step onboarding UI that walks brand
 * owners through creating a Wise Business personal API token and connecting
 * it to RippleUGC.
 *
 * Wise does NOT offer OAuth for payouts, so the user must generate a token
 * by hand. This wizard makes that process friendly: numbered instructions,
 * screenshot placeholders, inline links, and a progress indicator.
 *
 * Backend contract is unchanged — final step POSTs to
 * /api/brand/integrations/wise with { apiToken, live }.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Key,
  Mail,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Badge } from "@/components/ui/Badge";
import { useToast } from "@/lib/toast-context";
import {
  WISE_LINKS,
  WISE_SCREENSHOTS,
  WISE_STEPS,
  getNextStepIndex,
  getPrevStepIndex,
  type WizardScreenshotPlaceholder,
} from "./wizardConfig";

// ─── Types ──────────────────────────────────────────────────────────────────

export interface WiseOnboardingWizardProps {
  isOpen: boolean;
  onClose: () => void;
  onConnected: (profileName?: string) => void;
}

interface ConnectedResult {
  profileName?: string;
  live: boolean;
}

// Matches the same env gate used elsewhere in the integrations UI.
const APP_LIVE_MODE =
  typeof process !== "undefined" &&
  process.env.NEXT_PUBLIC_PAYMENT_MODE === "live";

const TOTAL_STEPS = WISE_STEPS.length;
const SPRING = { type: "spring" as const, stiffness: 400, damping: 25 };

// ─── Main Component ─────────────────────────────────────────────────────────

export function WiseOnboardingWizard({
  isOpen,
  onClose,
  onConnected,
}: WiseOnboardingWizardProps) {
  const toast = useToast();

  const [stepIndex, setStepIndex] = useState(1);
  const [apiToken, setApiToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [result, setResult] = useState<ConnectedResult | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);

  // Reset everything when the wizard is opened/closed.
  useEffect(() => {
    if (isOpen) {
      setStepIndex(1);
      setApiToken("");
      setShowToken(false);
      setLive(false);
      setError(null);
      setIsSubmitting(false);
      setResult(null);
    }
  }, [isOpen]);

  // Body-scroll lock while open.
  useEffect(() => {
    if (!isOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [isOpen]);

  // Move focus into the dialog on open for keyboard users.
  useEffect(() => {
    if (isOpen && dialogRef.current) {
      dialogRef.current.focus();
    }
  }, [isOpen, stepIndex]);

  const confirmClose = useCallback(() => {
    // Steps 1 and the final success step don't need a confirmation prompt.
    if (stepIndex === 1 || stepIndex === TOTAL_STEPS) {
      onClose();
      return;
    }
    const ok = confirm(
      "Cancel wizard? Your progress will be lost and you'll have to start over.",
    );
    if (ok) onClose();
  }, [stepIndex, onClose]);

  // Escape key closes (with confirmation on middle steps).
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") confirmClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, confirmClose]);

  const goNext = useCallback(() => {
    setError(null);
    setStepIndex((prev) => getNextStepIndex(WISE_STEPS, prev));
  }, []);

  const goBack = useCallback(() => {
    setError(null);
    setStepIndex((prev) => getPrevStepIndex(prev));
  }, []);

  const handleConnect = useCallback(async () => {
    const trimmed = apiToken.trim();
    if (!trimmed) {
      setError("Please paste your Wise API token.");
      return;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/brand/integrations/wise", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiToken: trimmed,
          live: live && APP_LIVE_MODE,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to connect Wise",
        );
      }
      const profileName =
        typeof data.profileName === "string" ? data.profileName : undefined;
      toast.success("Wise connected");
      setResult({ profileName, live: live && APP_LIVE_MODE });
      setStepIndex(TOTAL_STEPS); // jump to success
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to connect Wise";
      setError(message);
    } finally {
      setIsSubmitting(false);
    }
  }, [apiToken, live, toast]);

  const finish = useCallback(() => {
    if (result) onConnected(result.profileName);
    else onClose();
  }, [result, onConnected, onClose]);

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
          role="presentation"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={confirmClose}
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
          />

          <motion.div
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="wise-wizard-title"
            initial={{ opacity: 0, scale: 0.96, y: 16 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 16 }}
            transition={{ type: "spring", stiffness: 360, damping: 28 }}
            className="relative w-full max-w-xl glass-panel overflow-hidden shadow-2xl outline-none"
          >
            {/* Ambient glow */}
            <div className="absolute -top-20 -right-16 w-40 h-40 rounded-full bg-emerald-500/20 blur-3xl pointer-events-none" />
            <div className="absolute -bottom-20 -left-16 w-40 h-40 rounded-full bg-blue-500/20 blur-3xl pointer-events-none" />

            <div className="relative z-10 flex flex-col max-h-[90vh]">
              <WizardHeader
                stepIndex={stepIndex}
                totalSteps={TOTAL_STEPS}
                onClose={confirmClose}
              />

              <div className="px-6 pb-6 overflow-y-auto">
                <AnimatePresence mode="wait">
                  <motion.div
                    key={stepIndex}
                    initial={{ opacity: 0, x: 24 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -24 }}
                    transition={SPRING}
                  >
                    {stepIndex === 1 && <StepWelcome onNext={goNext} />}
                    {stepIndex === 2 && (
                      <StepLogin onNext={goNext} onBack={goBack} />
                    )}
                    {stepIndex === 3 && (
                      <StepNavigate onNext={goNext} onBack={goBack} />
                    )}
                    {stepIndex === 4 && (
                      <StepCreateToken
                        onNext={goNext}
                        onBack={goBack}
                        onSkipToPaste={() => setStepIndex(5)}
                      />
                    )}
                    {stepIndex === 5 && (
                      <StepPaste
                        apiToken={apiToken}
                        setApiToken={setApiToken}
                        showToken={showToken}
                        setShowToken={setShowToken}
                        live={live}
                        setLive={setLive}
                        error={error}
                        isSubmitting={isSubmitting}
                        onSubmit={handleConnect}
                        onBack={goBack}
                      />
                    )}
                    {stepIndex === 6 && result && (
                      <StepSuccess result={result} onDone={finish} />
                    )}
                  </motion.div>
                </AnimatePresence>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

// ─── Shared sub-components ──────────────────────────────────────────────────

interface WizardHeaderProps {
  stepIndex: number;
  totalSteps: number;
  onClose: () => void;
}

function WizardHeader({ stepIndex, totalSteps, onClose }: WizardHeaderProps) {
  const progressPct = (stepIndex / totalSteps) * 100;
  return (
    <div className="px-6 pt-6 pb-4">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-500 dark:text-emerald-400">
            <ArrowRightLeft className="h-4 w-4" />
          </div>
          <h3
            id="wise-wizard-title"
            className="text-base font-semibold text-themed"
          >
            Connect Wise
          </h3>
          <Badge variant="glass" className="ml-1">
            Step {stepIndex} of {totalSteps}
          </Badge>
        </div>
        <button
          onClick={onClose}
          aria-label="Close wizard"
          className="rounded-full p-2 text-themed-muted bg-themed-hover hover:text-themed transition-colors"
        >
          <X size={18} />
        </button>
      </div>

      <div className="h-1 w-full rounded-full bg-black/5 dark:bg-white/5 overflow-hidden">
        <motion.div
          className="h-full bg-gradient-to-r from-emerald-400 to-blue-500"
          initial={false}
          animate={{ width: `${progressPct}%` }}
          transition={{ type: "spring", stiffness: 200, damping: 26 }}
        />
      </div>
    </div>
  );
}

interface ScreenshotFrameProps {
  screenshot: WizardScreenshotPlaceholder;
}

function ScreenshotFrame({ screenshot }: ScreenshotFrameProps) {
  // Displays a placeholder until a real screenshot exists at the given path.
  // Once the image is added to /public, swap the div for <Image src={...} />.
  return (
    <div className="surface-secondary rounded-lg aspect-video flex flex-col items-center justify-center text-center text-themed-dim text-sm p-4 border-2 border-dashed border-themed gap-2">
      <div className="text-2xl" aria-hidden>
        📸
      </div>
      <p className="font-medium text-themed-muted max-w-md">
        Screenshot: {screenshot.description}
      </p>
      <span className="text-xs opacity-70">
        Replace with real screenshot at <code>{screenshot.path}</code>
      </span>
    </div>
  );
}

interface StepFooterProps {
  primaryLabel: string;
  onPrimary: () => void;
  primaryDisabled?: boolean;
  primaryLoading?: boolean;
  primaryIcon?: React.ReactNode;
  onBack?: () => void;
  backLabel?: string;
  extra?: React.ReactNode;
}

function StepFooter({
  primaryLabel,
  onPrimary,
  primaryDisabled,
  primaryLoading,
  primaryIcon,
  onBack,
  backLabel = "Back",
  extra,
}: StepFooterProps) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-5 mt-5 border-t border-themed">
      <div className="flex items-center gap-2">
        {onBack && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onBack}
            aria-label={backLabel}
          >
            <ArrowLeft className="h-4 w-4 mr-1" />
            {backLabel}
          </Button>
        )}
        {extra}
      </div>
      <Button
        variant="primary"
        size="sm"
        onClick={onPrimary}
        isLoading={primaryLoading}
        disabled={primaryDisabled}
      >
        {primaryLabel}
        {primaryIcon ?? <ArrowRight className="h-4 w-4 ml-1" />}
      </Button>
    </div>
  );
}

// ─── Step 1: Welcome ────────────────────────────────────────────────────────

function StepWelcome({ onNext }: { onNext: () => void }) {
  return (
    <div>
      <SectionHeader
        icon={<Sparkles className="h-4 w-4 text-emerald-500 dark:text-emerald-400" />}
        title="Connect your Wise account"
      />
      <p className="text-sm text-themed-muted mb-4">
        Wise lets you send creator payouts directly from your Wise Business
        balance. This wizard will walk you through creating an API token in
        about 3 minutes.
      </p>

      <div className="space-y-2 mb-4">
        <CheckRow>A Wise Business account (personal accounts won&apos;t work)</CheckRow>
        <CheckRow>
          <span className="inline-flex items-center gap-1.5">
            <Clock className="h-3.5 w-3.5 text-themed-dim" />3 minutes to create
            an API token
          </span>
        </CheckRow>
      </div>

      <a
        href={WISE_LINKS.businessSignup}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1.5 text-xs text-blue-500 hover:text-blue-400"
      >
        Don&apos;t have a Wise Business account yet? Sign up at wise.com/business
        <ExternalLink className="h-3 w-3" />
      </a>

      <StepFooter
        primaryLabel="Let's start"
        onPrimary={onNext}
        primaryIcon={<ChevronRight className="h-4 w-4 ml-1" />}
      />
    </div>
  );
}

// ─── Step 2: Log into Wise ──────────────────────────────────────────────────

function StepLogin({
  onNext,
  onBack,
}: {
  onNext: () => void;
  onBack: () => void;
}) {
  return (
    <div>
      <SectionHeader
        icon={<ExternalLink className="h-4 w-4 text-blue-500 dark:text-blue-400" />}
        title="Log into Wise"
      />
      <p className="text-sm text-themed-muted mb-4">
        Open Wise in a new tab and make sure you&apos;re on your{" "}
        <strong className="text-themed">Business profile</strong> (not your
        personal profile).
      </p>

      <ScreenshotFrame screenshot={WISE_SCREENSHOTS.login} />

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <a
          href={WISE_LINKS.settings}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 h-9 px-4 text-sm rounded-xl glass-button text-themed"
        >
          Open Wise
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
        <span className="text-xs text-themed-dim">
          Opens wise.com/settings in a new tab
        </span>
      </div>

      <StepFooter
        primaryLabel="I'm logged in"
        primaryIcon={<Check className="h-4 w-4 ml-1" />}
        onPrimary={onNext}
        onBack={onBack}
      />
    </div>
  );
}

// ─── Step 3: Find API tokens ────────────────────────────────────────────────

function StepNavigate({
  onNext,
  onBack,
}: {
  onNext: () => void;
  onBack: () => void;
}) {
  return (
    <div>
      <SectionHeader
        icon={<Key className="h-4 w-4 text-violet-500 dark:text-violet-400" />}
        title="Navigate to API tokens"
      />
      <p className="text-sm text-themed-muted mb-4">
        Inside your Wise Business account:
      </p>

      <NumberedList>
        <li>
          Click your avatar (top right) →{" "}
          <strong className="text-themed">Settings</strong>
        </li>
        <li>
          Find <strong className="text-themed">Integrations and tools</strong>{" "}
          <span className="text-themed-dim">
            (it might appear under a slightly different name depending on your
            account age)
          </span>
        </li>
        <li>
          Look for <strong className="text-themed">API access</strong> or{" "}
          <strong className="text-themed">API tokens</strong> section
        </li>
      </NumberedList>

      <ScreenshotFrame screenshot={WISE_SCREENSHOTS.navigate} />

      <div className="mt-4 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-themed-muted">Can&apos;t find it?</span>
          <a
            href={WISE_LINKS.apiTokens}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-blue-500 hover:text-blue-400"
          >
            Try this direct link
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-themed-muted">Still not there?</span>
          <a
            href={WISE_LINKS.supportEmail}
            className="inline-flex items-center gap-1 text-xs text-blue-500 hover:text-blue-400"
          >
            <Mail className="h-3 w-3" />
            Email api@wise.com to request API access
          </a>
        </div>
      </div>

      <StepFooter
        primaryLabel="I found it"
        primaryIcon={<Check className="h-4 w-4 ml-1" />}
        onPrimary={onNext}
        onBack={onBack}
      />
    </div>
  );
}

// ─── Step 4: Create a new token ─────────────────────────────────────────────

function StepCreateToken({
  onNext,
  onBack,
  onSkipToPaste,
}: {
  onNext: () => void;
  onBack: () => void;
  onSkipToPaste: () => void;
}) {
  const toast = useToast();
  const defaultTokenName = "RippleUGC Payouts";

  const copyName = () => {
    navigator.clipboard
      ?.writeText(defaultTokenName)
      .then(() => toast.success("Copied token name"))
      .catch(() => toast.error("Couldn't copy to clipboard"));
  };

  return (
    <div>
      <SectionHeader
        icon={<Key className="h-4 w-4 text-emerald-500 dark:text-emerald-400" />}
        title="Create a Full Access token"
      />
      <p className="text-sm text-themed-muted mb-4">
        In the API tokens section:
      </p>

      <NumberedList>
        <li>
          Click <strong className="text-themed">Add new token</strong>
        </li>
        <li className="flex flex-wrap items-center gap-2">
          <span>
            Name it: <code className="surface-secondary rounded px-1.5 py-0.5 text-xs">{defaultTokenName}</code>
          </span>
          <button
            type="button"
            onClick={copyName}
            className="inline-flex items-center gap-1 text-xs text-blue-500 hover:text-blue-400"
          >
            <Copy className="h-3 w-3" /> Copy
          </button>
        </li>
        <li>
          Permission level: <strong className="text-themed">Full Access</strong>
        </li>
        <li>
          Click <strong className="text-themed">Create token</strong>
        </li>
        <li>
          <strong className="text-themed">Copy the token immediately</strong> —
          Wise only shows it once.
        </li>
      </NumberedList>

      <ScreenshotFrame screenshot={WISE_SCREENSHOTS.create} />

      <div className="mt-4 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-amber-700 dark:text-amber-300">
        <ShieldAlert className="h-4 w-4 mt-0.5 shrink-0" />
        <p className="text-xs">
          Keep this token secret. Anyone with it can move money out of your
          Wise account. RippleUGC stores it encrypted at rest.
        </p>
      </div>

      <StepFooter
        primaryLabel="Next"
        primaryIcon={<Check className="h-4 w-4 ml-1" />}
        onPrimary={onNext}
        onBack={onBack}
        extra={
          <button
            type="button"
            onClick={onSkipToPaste}
            className="text-xs text-themed-muted hover:text-themed underline decoration-dotted underline-offset-4"
          >
            Skip — I already have a token
          </button>
        }
      />
    </div>
  );
}

// ─── Step 5: Paste + test ───────────────────────────────────────────────────

interface StepPasteProps {
  apiToken: string;
  setApiToken: (value: string) => void;
  showToken: boolean;
  setShowToken: (value: boolean) => void;
  live: boolean;
  setLive: (value: boolean) => void;
  error: string | null;
  isSubmitting: boolean;
  onSubmit: () => void;
  onBack: () => void;
}

function StepPaste({
  apiToken,
  setApiToken,
  showToken,
  setShowToken,
  live,
  setLive,
  error,
  isSubmitting,
  onSubmit,
  onBack,
}: StepPasteProps) {
  const liveAllowed = APP_LIVE_MODE;
  const hint = useMemo(() => {
    if (!liveAllowed) {
      return "Live mode is disabled on this deployment. Credentials will test against the sandbox environment.";
    }
    return live
      ? "Using live credentials — real payouts will be processed."
      : "Using sandbox credentials — test only, no money moves.";
  }, [liveAllowed, live]);

  return (
    <div>
      <SectionHeader
        icon={<Key className="h-4 w-4 text-blue-500 dark:text-blue-400" />}
        title="Paste your API token"
      />
      <p className="text-sm text-themed-muted mb-4">
        Paste the Full Access token you just created. We&apos;ll test the
        connection against Wise before saving.
      </p>

      <div className="space-y-3">
        <div>
          <label
            htmlFor="wise-api-token"
            className="text-sm text-themed-muted mb-1.5 block"
          >
            Wise API Token
          </label>
          <div className="relative">
            <Input
              id="wise-api-token"
              type={showToken ? "text" : "password"}
              value={apiToken}
              onChange={(e) => setApiToken(e.target.value)}
              placeholder="Paste Wise API Token"
              autoComplete="off"
              spellCheck={false}
              className="pr-11"
            />
            <button
              type="button"
              onClick={() => setShowToken(!showToken)}
              aria-label={showToken ? "Hide token" : "Show token"}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-themed-muted hover:text-themed transition-colors"
            >
              {showToken ? (
                <EyeOff className="h-4 w-4" />
              ) : (
                <Eye className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>

        <div className="rounded-lg border border-themed p-3">
          <label className="flex items-start gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={live && liveAllowed}
              disabled={!liveAllowed}
              onChange={(e) => setLive(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-themed accent-emerald-500 disabled:opacity-40"
            />
            <span className="text-sm text-themed">
              This is a{" "}
              <strong className="font-semibold">Live</strong> Wise account
              <span className="block text-xs text-themed-dim mt-0.5">
                {hint}
              </span>
            </span>
          </label>
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-red-600 dark:text-red-300">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
            <p className="text-xs">{error}</p>
          </div>
        )}
      </div>

      <StepFooter
        primaryLabel={isSubmitting ? "Connecting…" : "Connect"}
        primaryIcon={<Check className="h-4 w-4 ml-1" />}
        onPrimary={onSubmit}
        primaryDisabled={!apiToken.trim() || isSubmitting}
        primaryLoading={isSubmitting}
        onBack={onBack}
      />
    </div>
  );
}

// ─── Step 6: Success ────────────────────────────────────────────────────────

function StepSuccess({
  result,
  onDone,
}: {
  result: ConnectedResult;
  onDone: () => void;
}) {
  return (
    <div>
      <div className="flex flex-col items-center text-center py-4">
        <motion.div
          initial={{ scale: 0.6, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ type: "spring", stiffness: 320, damping: 20 }}
          className="p-3 rounded-full bg-emerald-500/15 text-emerald-500 dark:text-emerald-400 mb-3"
        >
          <CheckCircle2 className="h-8 w-8" />
        </motion.div>
        <h4 className="text-lg font-semibold text-themed mb-1">Connected!</h4>
        <p className="text-sm text-themed-muted max-w-md">
          Wise is ready to go. When you send creator payouts, the money will
          flow from your Wise Business balance.
        </p>
      </div>

      <div className="rounded-lg surface-card p-4 space-y-2">
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-themed-dim">Profile</span>
          <span className="text-sm font-medium text-themed truncate">
            {result.profileName ?? "Wise Business"}
          </span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-themed-dim">Mode</span>
          <Badge variant={result.live ? "success" : "warning"}>
            {result.live ? "Live" : "Sandbox"}
          </Badge>
        </div>
      </div>

      <div className="flex justify-end pt-5 mt-5 border-t border-themed">
        <Button variant="primary" size="sm" onClick={onDone}>
          Done
          <Check className="h-4 w-4 ml-1" />
        </Button>
      </div>
    </div>
  );
}

// ─── Small presentational helpers ──────────────────────────────────────────

function SectionHeader({
  icon,
  title,
}: {
  icon: React.ReactNode;
  title: string;
}) {
  return (
    <div className="flex items-center gap-2 mb-3 pb-3 border-b border-themed">
      {icon}
      <h4 className="text-base font-semibold text-themed">{title}</h4>
    </div>
  );
}

function CheckRow({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2 text-sm text-themed-muted">
      <Check className="h-4 w-4 mt-0.5 shrink-0 text-emerald-500 dark:text-emerald-400" />
      <span>{children}</span>
    </div>
  );
}

function NumberedList({ children }: { children: React.ReactNode }) {
  return (
    <ol className="list-decimal list-outside pl-5 space-y-2 text-sm text-themed-muted mb-4 marker:text-themed-dim marker:font-semibold">
      {children}
    </ol>
  );
}
