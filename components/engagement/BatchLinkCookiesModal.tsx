"use client";

import { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { AlertTriangle, CheckCircle, Copy, Instagram } from "lucide-react";
import { useToast } from "@/lib/toast-context";

interface AccountInfo {
  id: string;
  platform: string;
  username: string;
  cookieLinked: boolean;
  cookieExpired: boolean;
  cookieExpiresInDays: number | null;
}

interface BatchLinkCookiesModalProps {
  accounts: AccountInfo[];
  onClose: () => void;
  onSuccess: () => void;
}

const CONSOLE_SCRIPT = `var _c=await cookieStore.getAll();var _f=_c.map(k=>({name:k.name,value:k.value,domain:k.domain||'.'+location.hostname,path:k.path||'/'}));console.log(JSON.stringify(_f,null,2));`;

export function BatchLinkCookiesModal({
  accounts,
  onClose,
  onSuccess,
}: BatchLinkCookiesModalProps) {
  const toast = useToast();

  // Track which account is being captured
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
  const [cookieJson, setCookieJson] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Track which accounts have been successfully linked in this session
  const [linkedIds, setLinkedIds] = useState<Set<string>>(new Set());

  const activeAccount = accounts.find((a) => a.id === activeAccountId);

  const handleCapture = async () => {
    if (!activeAccount) return;
    setError(null);

    const isInstagram = activeAccount.platform.toUpperCase() === "INSTAGRAM";
    const requiredCookies = isInstagram
      ? ["sessionid", "csrftoken", "ds_user_id"]
      : ["sessionid", "tt_csrf_token"];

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

    // Inject sessionid
    const domain = isInstagram ? ".instagram.com" : ".tiktok.com";
    const existingSessionIdx = parsed.findIndex(
      (c) => c.name?.toLowerCase() === "sessionid"
    );
    if (existingSessionIdx >= 0) {
      parsed[existingSessionIdx] = { ...parsed[existingSessionIdx], value: sessionId.trim() };
    } else {
      parsed.push({ name: "sessionid", value: sessionId.trim(), domain, path: "/" });
    }

    // Validate required cookies
    const cookieNames = parsed.map((c) => c.name?.toLowerCase());
    const missing = requiredCookies.filter(
      (r) => !cookieNames.includes(r.toLowerCase())
    );
    if (missing.length > 0) {
      setError(
        `Missing required cookies: ${missing.join(", ")}. Make sure you're logged in before copying.`
      );
      return;
    }

    setIsSaving(true);
    try {
      const res = await fetch(`/api/accounts/${activeAccount.id}/cookies`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cookies: parsed }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Save failed" }));
        setError(data.error ?? "Failed to save cookies");
        return;
      }

      toast.success(`@${activeAccount.username} linked successfully!`);
      setLinkedIds((prev) => new Set([...prev, activeAccount.id]));

      // Reset form for next account
      setActiveAccountId(null);
      setCookieJson("");
      setSessionId("");
      setError(null);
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

  const handleDone = () => {
    if (linkedIds.size > 0) onSuccess();
    onClose();
  };

  // Group accounts by platform
  const instagramAccounts = accounts.filter((a) => a.platform.toUpperCase() === "INSTAGRAM");
  const tiktokAccounts = accounts.filter((a) => a.platform.toUpperCase() === "TIKTOK");

  return (
    <Modal isOpen onClose={handleDone} title="Link Browser Sessions">
      <div className="space-y-4">
        {!activeAccountId ? (
          <>
            <p className="text-sm text-themed-muted">
              Link your browser sessions for each account. Log into each account in your browser, then click &quot;Capture&quot; to save the session cookies.
            </p>

            <div className="flex items-start gap-2 p-3 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-400">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>
                Use Instagram/TikTok&apos;s built-in account switcher to switch between accounts without logging out.
              </span>
            </div>

            {/* Instagram accounts */}
            {instagramAccounts.length > 0 && (
              <div>
                <h3 className="text-xs font-medium text-themed-dim uppercase tracking-wide mb-2">Instagram</h3>
                <div className="space-y-2">
                  {instagramAccounts.map((account) => {
                    const justLinked = linkedIds.has(account.id);
                    const isLinked = justLinked || (account.cookieLinked && !account.cookieExpired);
                    return (
                      <div
                        key={account.id}
                        className="flex items-center justify-between p-3 rounded-lg border border-themed bg-black/5 dark:bg-white/5"
                      >
                        <div className="flex items-center gap-2">
                          <Instagram className="w-4 h-4 text-pink-500" />
                          <span className="text-sm text-themed">@{account.username}</span>
                          {justLinked ? (
                            <Badge variant="success" className="text-[10px]">Just linked</Badge>
                          ) : account.cookieLinked ? (
                            account.cookieExpired ? (
                              <Badge variant="error" className="text-[10px]">Expired</Badge>
                            ) : (
                              <Badge variant="success" className="text-[10px]">
                                Linked{account.cookieExpiresInDays != null ? ` (${account.cookieExpiresInDays}d)` : ""}
                              </Badge>
                            )
                          ) : (
                            <Badge variant="default" className="text-[10px]">Not linked</Badge>
                          )}
                        </div>
                        <Button
                          variant={isLinked ? "secondary" : "primary"}
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => {
                            setActiveAccountId(account.id);
                            setCookieJson("");
                            setSessionId("");
                            setError(null);
                          }}
                        >
                          {isLinked ? "Re-link" : "Capture"}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* TikTok accounts */}
            {tiktokAccounts.length > 0 && (
              <div>
                <h3 className="text-xs font-medium text-themed-dim uppercase tracking-wide mb-2">TikTok</h3>
                <div className="space-y-2">
                  {tiktokAccounts.map((account) => {
                    const justLinked = linkedIds.has(account.id);
                    const isLinked = justLinked || (account.cookieLinked && !account.cookieExpired);
                    return (
                      <div
                        key={account.id}
                        className="flex items-center justify-between p-3 rounded-lg border border-themed bg-black/5 dark:bg-white/5"
                      >
                        <div className="flex items-center gap-2">
                          <svg className="w-4 h-4 fill-current text-themed" viewBox="0 0 448 512" xmlns="http://www.w3.org/2000/svg">
                            <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
                          </svg>
                          <span className="text-sm text-themed">@{account.username}</span>
                          {justLinked ? (
                            <Badge variant="success" className="text-[10px]">Just linked</Badge>
                          ) : account.cookieLinked ? (
                            account.cookieExpired ? (
                              <Badge variant="error" className="text-[10px]">Expired</Badge>
                            ) : (
                              <Badge variant="success" className="text-[10px]">
                                Linked{account.cookieExpiresInDays != null ? ` (${account.cookieExpiresInDays}d)` : ""}
                              </Badge>
                            )
                          ) : (
                            <Badge variant="default" className="text-[10px]">Not linked</Badge>
                          )}
                        </div>
                        <Button
                          variant={isLinked ? "secondary" : "primary"}
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => {
                            setActiveAccountId(account.id);
                            setCookieJson("");
                            setSessionId("");
                            setError(null);
                          }}
                        >
                          {isLinked ? "Re-link" : "Capture"}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex justify-end pt-2">
              <Button variant="primary" onClick={handleDone}>
                Done
              </Button>
            </div>
          </>
        ) : (
          <>
            {/* Capture form for a specific account */}
            <div className="flex items-center gap-2 mb-2">
              <button
                onClick={() => {
                  setActiveAccountId(null);
                  setError(null);
                }}
                className="text-xs text-blue-400 hover:text-blue-300"
              >
                &larr; Back
              </button>
              <span className="text-sm font-medium text-themed">
                Capturing @{activeAccount?.username}
              </span>
              <Badge variant="default" className="text-[10px]">
                {activeAccount?.platform}
              </Badge>
            </div>

            {/* Step 1: Console script */}
            <div className="space-y-3">
              <div className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-500/20 text-xs font-bold text-blue-400">
                  1
                </span>
                <div className="text-sm text-themed w-full">
                  <p className="font-medium">Copy cookies from the console</p>
                  <p className="text-xs text-themed-dim mt-1">
                    Make sure you&apos;re logged into <strong>@{activeAccount?.username}</strong> on {activeAccount?.platform.toUpperCase() === "INSTAGRAM" ? "instagram.com" : "tiktok.com"}
                  </p>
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
                    <li>Press <strong className="text-themed-muted">F12</strong> to open DevTools</li>
                    <li>Click the <strong className="text-themed-muted">Console</strong> tab</li>
                    <li>Paste the script and press Enter</li>
                    <li>Right-click the JSON output → <strong className="text-themed-muted">Copy string contents</strong></li>
                    <li>Paste below</li>
                  </ol>
                </div>
              </div>

              <textarea
                className="w-full h-24 rounded-lg border border-themed bg-black/20 p-3 text-xs font-mono text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-blue-500/50 resize-none"
                placeholder='[{"name":"csrftoken","value":"...","domain":".instagram.com","path":"/"},...]'
                value={cookieJson}
                onChange={(e) => {
                  setCookieJson(e.target.value);
                  setError(null);
                }}
              />

              {/* Step 2: Session ID */}
              <div className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-500/20 text-xs font-bold text-blue-400">
                  2
                </span>
                <div className="text-sm text-themed w-full">
                  <p className="font-medium">
                    Copy <code className="px-1 py-0.5 rounded bg-white/10 text-xs">sessionid</code> separately
                  </p>
                  <ol className="mt-2 text-xs text-themed-dim space-y-1 list-decimal ml-4">
                    <li>In DevTools, click the <strong className="text-themed-muted">Application</strong> tab</li>
                    <li>Expand <strong className="text-themed-muted">Cookies</strong> → click <strong className="text-themed-muted">https://{activeAccount?.platform.toUpperCase() === "INSTAGRAM" ? "www.instagram.com" : "www.tiktok.com"}</strong></li>
                    <li>Find <strong className="text-themed-muted">sessionid</strong> → double-click its value → copy</li>
                  </ol>
                </div>
              </div>

              <input
                type="text"
                className="w-full h-10 rounded-lg border border-themed bg-black/20 px-3 text-xs font-mono text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-blue-500/50"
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
                Required: {(activeAccount?.platform.toUpperCase() === "INSTAGRAM"
                  ? ["sessionid", "csrftoken", "ds_user_id"]
                  : ["sessionid", "tt_csrf_token"]
                ).map((c) => (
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

            <p className="text-xs text-themed-dim">
              Cookies are encrypted with AES-256-GCM before storage and never shared.
            </p>

            <div className="flex gap-3 pt-2">
              <Button
                variant="ghost"
                className="flex-1 border border-themed"
                onClick={() => {
                  setActiveAccountId(null);
                  setError(null);
                }}
              >
                Cancel
              </Button>
              <Button
                className="flex-1"
                onClick={handleCapture}
                isLoading={isSaving}
                disabled={!cookieJson.trim() || !sessionId.trim()}
              >
                Link @{activeAccount?.username}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
