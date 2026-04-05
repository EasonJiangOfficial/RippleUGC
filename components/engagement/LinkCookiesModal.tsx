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

const BOOKMARKLET_CODE = `javascript:void((async()=>{try{const c=await cookieStore.getAll();const f=c.map(k=>({name:k.name,value:k.value,domain:k.domain||'.'+location.hostname,path:k.path||'/'}));await navigator.clipboard.writeText(JSON.stringify(f,null,2));alert('Cookies copied! ('+f.length+' cookies) Paste them in RippleUGC.')}catch{const c=document.cookie.split(';').map(s=>{const[n,...v]=s.trim().split('=');return{name:n,value:v.join('='),domain:'.'+location.hostname,path:'/'}});await navigator.clipboard.writeText(JSON.stringify(c,null,2));alert('Cookies copied (fallback mode). Paste them in RippleUGC.')}})())`;

const CONSOLE_SCRIPT = `(async()=>{try{const c=await cookieStore.getAll();const f=c.map(k=>({name:k.name,value:k.value,domain:k.domain||'.'+location.hostname,path:k.path||'/'}));copy(JSON.stringify(f,null,2));console.log('Cookies copied to clipboard! ('+f.length+' cookies)');}catch{const c=document.cookie.split(';').map(s=>{const[n,...v]=s.trim().split('=');return{name:n,value:v.join('='),domain:'.'+location.hostname,path:'/'}});copy(JSON.stringify(c,null,2));console.log('Cookies copied (fallback mode - may be missing HttpOnly cookies)');}})();`;

export function LinkCookiesModal({
  accountId,
  platform,
  onClose,
  onSuccess,
}: LinkCookiesModalProps) {
  const toast = useToast();
  const [cookieJson, setCookieJson] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cookieMethod, setCookieMethod] = useState<"console" | "bookmarklet">("console");

  const isInstagram = platform.toUpperCase() === "INSTAGRAM";
  const requiredCookies = isInstagram
    ? INSTAGRAM_REQUIRED_COOKIES
    : TIKTOK_REQUIRED_COOKIES;

  const handleSubmit = async () => {
    setError(null);

    let parsed: Array<{ name: string; value: string; domain: string; path: string }>;
    try {
      parsed = JSON.parse(cookieJson.trim());
    } catch {
      setError("Invalid JSON. Please paste the cookie array exactly as copied.");
      return;
    }

    if (!Array.isArray(parsed) || parsed.length === 0) {
      setError("Expected a non-empty JSON array of cookies.");
      return;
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

  const copyBookmarklet = () => {
    navigator.clipboard.writeText(BOOKMARKLET_CODE);
    toast.success("Bookmarklet copied! Create a new bookmark and paste as the URL.");
  };

  const copyConsoleScript = () => {
    navigator.clipboard.writeText(CONSOLE_SCRIPT);
    toast.success("Console script copied! Paste it in your browser console.");
  };

  return (
    <Modal isOpen onClose={onClose} title="Link Browser Session">
      <div className="space-y-4">
        <p className="text-sm text-themed-muted">
          The auto account warmup scroll bot will automatically scroll and interact with posts on your feed for 5 minutes before and after each scheduled post time. This helps warm up your account around posting.
        </p>

        {/* Warning */}
        <div className="flex items-start gap-2 p-3 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-400">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>
            This bot scrolls your general feed — it cannot detect your niche or target audience. Do not rely on it as a standalone account warmup strategy. It is designed to add natural activity around your scheduled posts, not to replace niche-specific engagement.
          </span>
        </div>

        <p className="text-sm text-themed-muted font-medium">
          Follow these steps to link your browser session:
        </p>

        {/* Step-by-step instructions */}
        <div className="space-y-3">
          <div className="flex gap-3">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-500/20 text-xs font-bold text-blue-400">
              1
            </span>
            <div className="text-sm text-themed">
              <p>
                Log into{" "}
                <a
                  href={isInstagram ? "https://www.instagram.com" : "https://www.tiktok.com"}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-400 underline"
                >
                  {isInstagram ? "instagram.com" : "tiktok.com"}
                </a>{" "}
                in your browser
              </p>
            </div>
          </div>

          <div className="flex gap-3">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-500/20 text-xs font-bold text-blue-400">
              2
            </span>
            <div className="text-sm text-themed w-full">
              <p>Copy your cookies using one of these methods:</p>

              {/* Method tabs */}
              <div className="flex gap-1 mt-2 mb-2 p-0.5 rounded-md bg-white/5">
                <button
                  onClick={() => setCookieMethod("console")}
                  className={`flex-1 text-xs py-1 rounded transition-colors ${
                    cookieMethod === "console"
                      ? "bg-blue-500/20 text-blue-400 font-medium"
                      : "text-themed-dim hover:text-themed-muted"
                  }`}
                >
                  Console (easiest)
                </button>
                <button
                  onClick={() => setCookieMethod("bookmarklet")}
                  className={`flex-1 text-xs py-1 rounded transition-colors ${
                    cookieMethod === "bookmarklet"
                      ? "bg-blue-500/20 text-blue-400 font-medium"
                      : "text-themed-dim hover:text-themed-muted"
                  }`}
                >
                  Bookmarklet
                </button>
              </div>

              {cookieMethod === "console" ? (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="mt-1 h-7 text-xs border border-themed"
                    onClick={copyConsoleScript}
                  >
                    <Copy className="w-3 h-3 mr-1.5" />
                    Copy Console Script
                  </Button>
                  <ol className="mt-2 text-xs text-themed-dim space-y-1 list-decimal ml-4">
                    <li>Go to {isInstagram ? "instagram.com" : "tiktok.com"} and make sure you're logged in</li>
                    <li>Right-click anywhere on the page and choose <strong className="text-themed-muted">Inspect</strong> (or press F12)</li>
                    <li>Click the <strong className="text-themed-muted">Console</strong> tab at the top</li>
                    <li>Paste the copied script and press Enter</li>
                    <li>Your cookies are now on your clipboard, come back here and paste them below</li>
                  </ol>
                </>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="mt-1 h-7 text-xs border border-themed"
                    onClick={copyBookmarklet}
                  >
                    <Copy className="w-3 h-3 mr-1.5" />
                    Copy Bookmarklet Code
                  </Button>
                  <ol className="mt-2 text-xs text-themed-dim space-y-1 list-decimal ml-4">
                    <li>Click the button above to copy the code</li>
                    <li>Right-click your browser's bookmarks bar and choose "Add bookmark"</li>
                    <li>Name it anything (e.g. "Get Cookies")</li>
                    <li>Paste the copied code into the <strong className="text-themed-muted">URL</strong> field, then save</li>
                    <li>While on {isInstagram ? "instagram.com" : "tiktok.com"}, click the bookmark to copy your cookies</li>
                  </ol>
                </>
              )}
            </div>
          </div>

          <div className="flex gap-3">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-500/20 text-xs font-bold text-blue-400">
              3
            </span>
            <div className="text-sm text-themed">
              <p>Paste the copied cookies below:</p>
            </div>
          </div>
        </div>

        <textarea
          className="w-full h-32 rounded-lg border border-themed bg-black/20 p-3 text-xs font-mono text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-blue-500/50 resize-none"
          placeholder='[{"name":"sessionid","value":"...","domain":".instagram.com","path":"/"},...]'
          value={cookieJson}
          onChange={(e) => {
            setCookieJson(e.target.value);
            setError(null);
          }}
        />

        {/* Required cookies hint */}
        <div className="flex items-start gap-2 text-xs text-themed-dim">
          <CheckCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span>
            Required cookies: {requiredCookies.map((c) => (
              <code key={c} className="mx-0.5 px-1 py-0.5 rounded bg-white/10 text-themed-muted">{c}</code>
            ))}
          </span>
        </div>

        {error && (
          <div className="flex items-start gap-2 p-3 rounded-lg border border-red-500/30 bg-red-500/10 text-sm text-red-400">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Security note */}
        <p className="text-xs text-themed-dim">
          Your cookies are encrypted with AES-256-GCM before storage. They are only used by the engagement bot and never shared.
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
            disabled={!cookieJson.trim()}
          >
            Link Session
          </Button>
        </div>
      </div>
    </Modal>
  );
}
