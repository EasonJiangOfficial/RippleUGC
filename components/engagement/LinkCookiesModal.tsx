"use client";

import { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { AlertTriangle, CheckCircle, Copy } from "lucide-react";
import { useToast } from "@/lib/toast-context";

interface LinkCookiesModalProps {
  accountId: string;
  platform: string;
  onClose: () => void;
  onSuccess: () => void;
}

const INSTAGRAM_REQUIRED_COOKIES = ["sessionid", "csrftoken", "ds_user_id"];
const TIKTOK_REQUIRED_COOKIES = ["sessionid", "tt_csrf_token"];

// Script captures all non-HttpOnly cookies. sessionid is HttpOnly so it must be pasted separately.
const CONSOLE_SCRIPT = `var _c=await cookieStore.getAll();var _f=_c.map(k=>({name:k.name,value:k.value,domain:k.domain||'.'+location.hostname,path:k.path||'/'}));console.log(JSON.stringify(_f,null,2));`;

export function LinkCookiesModal({
  accountId,
  platform,
  onClose,
  onSuccess,
}: LinkCookiesModalProps) {
  const toast = useToast();
  const [cookieJson, setCookieJson] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isInstagram = platform.toUpperCase() === "INSTAGRAM";
  const requiredCookies = isInstagram
    ? INSTAGRAM_REQUIRED_COOKIES
    : TIKTOK_REQUIRED_COOKIES;

  const handleSubmit = async () => {
    setError(null);

    if (!sessionId.trim()) {
      setError("Please paste your sessionid value from the Application tab.");
      return;
    }

    let parsed: Array<{ name: string; value: string; domain: string; path: string }>;
    try {
      parsed = JSON.parse(cookieJson.trim());
    } catch {
      setError("Invalid JSON. Please paste the cookie output exactly as shown in the console.");
      return;
    }

    if (!Array.isArray(parsed) || parsed.length === 0) {
      setError("Expected a non-empty JSON array of cookies.");
      return;
    }

    // Inject the manually-provided sessionid into the cookie array
    const domain = isInstagram ? ".instagram.com" : ".tiktok.com";
    const existingSessionIdx = parsed.findIndex(
      (c) => c.name?.toLowerCase() === "sessionid"
    );
    if (existingSessionIdx >= 0) {
      parsed[existingSessionIdx] = { ...parsed[existingSessionIdx], value: sessionId.trim() };
    } else {
      parsed.push({ name: "sessionid", value: sessionId.trim(), domain, path: "/" });
    }

    // Validate required cookies are present
    const cookieNames = parsed.map((c) => c.name?.toLowerCase());
    const missing = requiredCookies.filter(
      (r) => !cookieNames.includes(r.toLowerCase())
    );
    if (missing.length > 0) {
      setError(
        `Missing required cookies: ${missing.join(", ")}. Make sure you're logged in to ${isInstagram ? "Instagram" : "TikTok"} before copying.`
      );
      return;
    }

    setIsSaving(true);
    try {
      const res = await fetch(`/api/accounts/${accountId}/cookies`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cookies: parsed }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Save failed" }));
        setError(data.error ?? "Failed to save cookies");
        return;
      }

      toast.success("Browser session linked successfully!");
      onSuccess();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setIsSaving(false);
    }
  };

  const copyConsoleScript = () => {
    navigator.clipboard.writeText(CONSOLE_SCRIPT);
    toast.success("Script copied!");
  };

  return (
    <Modal isOpen onClose={onClose} title="Link Browser Session">
      <div className="space-y-4">
        <p className="text-sm text-themed-muted">
          The warmup bot will automatically scroll and interact with posts on your feed for 5 minutes before and after each scheduled post. This helps warm up your account around posting.
        </p>

        {/* Warning */}
        <div className="flex items-start gap-2 p-3 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-700 dark:text-amber-300">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>
            This bot scrolls your general feed. It cannot detect your niche or target audience. It is designed to add natural activity around your scheduled posts, not to replace niche-specific engagement.
          </span>
        </div>

        {/* Step 1: Console script */}
        <div className="space-y-3">
          <div className="flex gap-3">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-500/15 text-xs font-bold text-blue-700 dark:text-blue-300">
              1
            </span>
            <div className="text-sm text-themed w-full">
              <p className="font-medium">Copy cookies from the console</p>
              <Button
                variant="ghost"
                size="sm"
                className="mt-2 h-7 text-xs border border-themed"
                onClick={copyConsoleScript}
              >
                <Copy className="w-3 h-3 mr-1.5" />
                Copy Console Script
              </Button>
              <ol className="mt-2 text-xs text-themed-dim space-y-1 list-decimal ml-4">
                <li>Go to {isInstagram ? "instagram.com" : "tiktok.com"} and make sure you&apos;re logged in</li>
                <li>Press <strong className="text-themed-muted">F12</strong> to open DevTools</li>
                <li>Click the <strong className="text-themed-muted">Console</strong> tab</li>
                <li>Paste the script and press Enter</li>
                <li>Right-click the JSON output → <strong className="text-themed-muted">Copy string contents</strong></li>
                <li>Paste it below</li>
              </ol>
            </div>
          </div>

          <textarea
            className="w-full h-28 rounded-lg border border-themed bg-[var(--surface-secondary)] p-3 text-xs font-mono text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-blue-500/50 resize-none"
            placeholder='[{"name":"csrftoken","value":"...","domain":".instagram.com","path":"/"},...]'
            value={cookieJson}
            onChange={(e) => {
              setCookieJson(e.target.value);
              setError(null);
            }}
          />

          {/* Step 2: Session ID from Application tab */}
          <div className="flex gap-3">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-500/15 text-xs font-bold text-blue-700 dark:text-blue-300">
              2
            </span>
            <div className="text-sm text-themed w-full">
              <p className="font-medium">Copy your <code className="px-1 py-0.5 rounded bg-black/10 dark:bg-white/10 text-xs">sessionid</code> separately</p>
              <ol className="mt-2 text-xs text-themed-dim space-y-1 list-decimal ml-4">
                <li>In DevTools, click the <strong className="text-themed-muted">Application</strong> tab</li>
                <li>In the left sidebar, expand <strong className="text-themed-muted">Cookies</strong> → click <strong className="text-themed-muted">https://{isInstagram ? "www.instagram.com" : "www.tiktok.com"}</strong></li>
                <li>Find <strong className="text-themed-muted">sessionid</strong> in the list</li>
                <li>Double-click its <strong className="text-themed-muted">Value</strong> and copy it</li>
              </ol>
            </div>
          </div>

          <input
            type="text"
            className="w-full h-10 rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-xs font-mono text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-blue-500/50"
            placeholder="Paste sessionid value here"
            value={sessionId}
            onChange={(e) => {
              setSessionId(e.target.value);
              setError(null);
            }}
          />
        </div>

        {/* Required cookies hint */}
        <div className="flex items-start gap-2 text-xs text-themed-dim">
          <CheckCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span>
            Required: {requiredCookies.map((c) => (
              <code key={c} className="mx-0.5 px-1 py-0.5 rounded bg-black/10 dark:bg-white/10 text-themed-muted">{c}</code>
            ))}
          </span>
        </div>

        {error && (
          <div className="flex items-start gap-2 p-3 rounded-lg border border-red-500/30 bg-red-500/10 text-sm text-red-700 dark:text-red-300">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Security note */}
        <p className="text-xs text-themed-dim">
          Your cookies are encrypted with AES-256-GCM before storage. They are only used by the warmup bot and never shared.
          {isInstagram ? " Instagram cookies expire after ~90 days." : " TikTok cookies expire after ~30 days."}
        </p>

        <div className="flex gap-3 pt-2">
          <Button
            variant="ghost"
            className="flex-1 border border-themed"
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            className="flex-1"
            onClick={handleSubmit}
            isLoading={isSaving}
            disabled={!cookieJson.trim() || !sessionId.trim()}
          >
            Link Session
          </Button>
        </div>
      </div>
    </Modal>
  );
}
