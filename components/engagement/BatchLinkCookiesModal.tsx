"use client";

import { useState, useCallback, useEffect } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { AlertTriangle, Instagram, ExternalLink, CheckCircle, XCircle } from "lucide-react";
// ExternalLink still used in install instructions
import { useToast } from "@/lib/toast-context";
import { isExtensionAvailable, getCookiesFromExtension } from "@/lib/cookie-bridge";

interface AccountInfo {
  id: string;
  platform: string;
  platformUserId: string;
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

const INSTAGRAM_REQUIRED = ["sessionid", "csrftoken", "ds_user_id"];
const TIKTOK_REQUIRED = ["sessionid"];

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

export function BatchLinkCookiesModal({
  accounts,
  onClose,
  onSuccess,
}: BatchLinkCookiesModalProps) {
  const toast = useToast();
  const [hasExtension, setHasExtension] = useState<boolean | null>(null);
  const [capturingId, setCapturingId] = useState<string | null>(null);
  const [linkedIds, setLinkedIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [detectedIgUser, setDetectedIgUser] = useState<string | null>(null);
  const [detectedTtUser, setDetectedTtUser] = useState<string | null>(null);

  // Check if extension is installed and detect current logged-in accounts
  useEffect(() => {
    const available = isExtensionAvailable();
    setHasExtension(available);

    if (available) {
      // Detect current Instagram account
      getCookiesFromExtension("instagram.com").then((cookies) => {
        if (!cookies) return;
        const dsUserId = cookies.find((c) => c.name === "ds_user_id");
        if (dsUserId) {
          const match = accounts.find(
            (a) => a.platform.toUpperCase() === "INSTAGRAM" && a.platformUserId === dsUserId.value
          );
          setDetectedIgUser(match ? `@${match.username}` : `Unknown (ID: ${dsUserId.value})`);
        } else {
          setDetectedIgUser(null);
        }
      });

      // Detect current TikTok account
      getCookiesFromExtension("tiktok.com").then((cookies) => {
        if (!cookies) return;
        const sessionCookie = cookies.find((c) => c.name === "sessionid");
        setDetectedTtUser(sessionCookie ? "Logged in" : null);
      });
    }
  }, [accounts]);

  const handleCapture = useCallback(async (account: AccountInfo) => {
    setCapturingId(account.id);
    setError(null);

    const isInstagram = account.platform.toUpperCase() === "INSTAGRAM";
    const domain = isInstagram ? "instagram.com" : "tiktok.com";
    const required = isInstagram ? INSTAGRAM_REQUIRED : TIKTOK_REQUIRED;

    // Capture cookies directly from the browser via extension
    const cookies = await getCookiesFromExtension(domain);

    if (!cookies || cookies.length === 0) {
      setError(
        "Could not read cookies. Make sure the Cookie Bridge extension is installed and you're logged into " +
        (isInstagram ? "Instagram" : "TikTok") + " in this browser."
      );
      setCapturingId(null);
      return;
    }

    // Validate required cookies are present
    const cookieNames = cookies.map((c) => c.name.toLowerCase());
    const missing = required.filter((r) => !cookieNames.includes(r));

    if (missing.length > 0) {
      setError(
        `Not logged in. Open ${isInstagram ? "instagram.com" : "tiktok.com"} in a new tab, log into @${account.username}, then come back and click Link again.`
      );
      setCapturingId(null);
      return;
    }

    // Verify the cookies belong to the correct account
    if (isInstagram) {
      const dsUserIdCookie = cookies.find((c) => c.name === "ds_user_id");
      if (dsUserIdCookie) {
        const loggedInUserId = dsUserIdCookie.value;
        if (loggedInUserId !== account.platformUserId) {
          const matchingAccount = accounts.find(
            (a) => a.platform.toUpperCase() === "INSTAGRAM" && a.platformUserId === loggedInUserId
          );
          if (matchingAccount && matchingAccount.id !== account.id) {
            setError(
              `You're logged into @${matchingAccount.username}, but trying to link @${account.username}. Switch accounts on Instagram first, then try again.`
            );
            setCapturingId(null);
            return;
          }
        }
      }
    }

    // Save cookies to API
    try {
      const res = await fetch(`/api/accounts/${account.id}/cookies`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cookies: cookies.map((c) => ({
            name: c.name,
            value: c.value,
            domain: c.domain,
            path: c.path,
          })),
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Save failed" }));
        setError(data.error ?? "Failed to save cookies");
        setCapturingId(null);
        return;
      }

      setLinkedIds((prev) => new Set([...prev, account.id]));
      toast.success(`@${account.username} linked!`);
    } catch {
      setError("Network error. Please try again.");
    }

    setCapturingId(null);
  }, [accounts, toast]);

  const handleDone = () => {
    if (linkedIds.size > 0) onSuccess();
    onClose();
  };

  const instagramAccounts = accounts.filter((a) => a.platform.toUpperCase() === "INSTAGRAM");
  const tiktokAccounts = accounts.filter((a) => a.platform.toUpperCase() === "TIKTOK");

  // Extension not detected
  if (hasExtension === false) {
    return (
      <Modal isOpen onClose={onClose} title="Link Browser Sessions">
        <div className="space-y-4">
          <div className="flex items-start gap-3 p-4 rounded-lg border border-amber-500/30 bg-amber-500/10">
            <AlertTriangle className="w-5 h-5 text-amber-400 mt-0.5 shrink-0" />
            <div>
              <p className="text-sm font-medium text-themed mb-1">
                Cookie Bridge Extension Required
              </p>
              <p className="text-xs text-themed-muted">
                Install the RippleUGC Cookie Bridge extension to link your accounts automatically. It&apos;s a tiny extension with no UI — it just allows RippleUGC to read your login sessions.
              </p>
            </div>
          </div>

          <div className="space-y-3 text-sm text-themed-muted">
            <div className="flex items-start gap-3">
              <span className="flex-shrink-0 w-6 h-6 rounded-full bg-blue-600/10 text-blue-500 text-xs font-bold flex items-center justify-center">1</span>
              <div>
                <p>Download and install the Cookie Bridge extension</p>
                <a
                  href="/rippleugc-cookie-bridge.zip"
                  download
                  className="inline-flex items-center gap-1.5 mt-2 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-500 transition-colors"
                >
                  <ExternalLink className="w-3 h-3" />
                  Download Extension
                </a>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <span className="flex-shrink-0 w-6 h-6 rounded-full bg-blue-600/10 text-blue-500 text-xs font-bold flex items-center justify-center">2</span>
              <div>
                <p>Unzip the file, then install in Chrome:</p>
                <ol className="mt-1 text-xs text-themed-dim space-y-0.5 list-decimal ml-4">
                  <li>Go to <code className="px-1 py-0.5 rounded bg-white/10">chrome://extensions</code></li>
                  <li>Enable <strong className="text-themed-muted">Developer mode</strong> (top right)</li>
                  <li>Click <strong className="text-themed-muted">Load unpacked</strong> and select the unzipped folder</li>
                </ol>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <span className="flex-shrink-0 w-6 h-6 rounded-full bg-blue-600/10 text-blue-500 text-xs font-bold flex items-center justify-center">3</span>
              <p>Come back here and click &quot;Link&quot; on each account — just log in and close the window.</p>
            </div>
          </div>

          <p className="text-xs text-themed-dim">
            Your cookies are encrypted with AES-256-GCM and only used by the warmup bot. Never shared.
          </p>

          <div className="flex gap-3 pt-2">
            <Button variant="ghost" className="flex-1 border border-themed" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal isOpen onClose={handleDone} title="Link Browser Sessions">
      <div className="space-y-4">
        <p className="text-sm text-themed-muted">
          Log into each account on Instagram/TikTok in your browser, then click &quot;Link&quot; to capture the session. To switch accounts, log out and log back in on the platform.
        </p>

        {/* Currently detected accounts */}
        <div className="p-3 rounded-lg border border-themed bg-black/5 dark:bg-white/5 space-y-1.5">
          <p className="text-xs font-medium text-themed-dim uppercase tracking-wide">Currently logged in</p>
          {instagramAccounts.length > 0 && (
            <div className="flex items-center gap-2 text-sm">
              <Instagram className="w-3.5 h-3.5 text-pink-500" />
              <span className="text-themed-muted">
                {detectedIgUser ?? <span className="text-themed-dim">Not logged in</span>}
              </span>
            </div>
          )}
          {tiktokAccounts.length > 0 && (
            <div className="flex items-center gap-2 text-sm">
              <TikTokIcon className="w-3.5 h-3.5 text-themed" />
              <span className="text-themed-muted">
                {detectedTtUser ?? <span className="text-themed-dim">Not logged in</span>}
              </span>
            </div>
          )}
          <p className="text-[10px] text-themed-dim mt-1">
            To link a different account, log out on the platform and log back in, then click Link.
          </p>
        </div>

        {/* Instagram accounts */}
        {instagramAccounts.length > 0 && (
          <div>
            <h3 className="text-xs font-medium text-themed-dim uppercase tracking-wide mb-2">Instagram</h3>
            <div className="space-y-2">
              {instagramAccounts.map((account) => {
                const justLinked = linkedIds.has(account.id);
                const isLinked = justLinked || (account.cookieLinked && !account.cookieExpired);
                const isCapturing = capturingId === account.id;
                return (
                  <div
                    key={account.id}
                    className="flex items-center justify-between p-3 rounded-lg border border-themed bg-black/5 dark:bg-white/5"
                  >
                    <div className="flex items-center gap-2">
                      <Instagram className="w-4 h-4 text-pink-500" />
                      <span className="text-sm text-themed">@{account.username}</span>
                      {justLinked ? (
                        <CheckCircle className="w-4 h-4 text-green-500" />
                      ) : account.cookieLinked ? (
                        account.cookieExpired ? (
                          <Badge variant="error" className="text-[10px]">Expired</Badge>
                        ) : (
                          <Badge variant="success" className="text-[10px]">
                            Linked{account.cookieExpiresInDays != null ? ` (${account.cookieExpiresInDays}d)` : ""}
                          </Badge>
                        )
                      ) : null}
                    </div>
                    <Button
                      variant={isLinked && !isCapturing ? "secondary" : "primary"}
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => handleCapture(account)}
                      isLoading={isCapturing}
                      disabled={isCapturing || (capturingId !== null && capturingId !== account.id)}
                    >
                      {isCapturing ? "Capturing..." : isLinked ? "Re-link" : "Link"}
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
                const isCapturing = capturingId === account.id;
                return (
                  <div
                    key={account.id}
                    className="flex items-center justify-between p-3 rounded-lg border border-themed bg-black/5 dark:bg-white/5"
                  >
                    <div className="flex items-center gap-2">
                      <TikTokIcon className="w-4 h-4 text-themed" />
                      <span className="text-sm text-themed">@{account.username}</span>
                      {justLinked ? (
                        <CheckCircle className="w-4 h-4 text-green-500" />
                      ) : account.cookieLinked ? (
                        account.cookieExpired ? (
                          <Badge variant="error" className="text-[10px]">Expired</Badge>
                        ) : (
                          <Badge variant="success" className="text-[10px]">
                            Linked{account.cookieExpiresInDays != null ? ` (${account.cookieExpiresInDays}d)` : ""}
                          </Badge>
                        )
                      ) : null}
                    </div>
                    <Button
                      variant={isLinked && !isCapturing ? "secondary" : "primary"}
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => handleCapture(account)}
                      isLoading={isCapturing}
                      disabled={isCapturing || (capturingId !== null && capturingId !== account.id)}
                    >
                      {isCapturing ? "Capturing..." : isLinked ? "Re-link" : "Link"}
                    </Button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 p-3 rounded-lg border border-red-500/30 bg-red-500/10 text-sm text-red-400">
            <XCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <p className="text-xs text-themed-dim">
          Cookies are encrypted with AES-256-GCM and only used by the warmup bot. Never shared.
        </p>

        <div className="flex justify-end pt-2">
          <Button variant="primary" onClick={handleDone}>
            Done
          </Button>
        </div>
      </div>
    </Modal>
  );
}
