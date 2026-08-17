"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { AlertTriangle, Instagram, ExternalLink, CheckCircle, XCircle } from "lucide-react";
import { useToast } from "@/lib/toast-context";
import {
  checkExtensionReachable,
  getCookiesFromExtension,
  clearCookiesViaExtension,
} from "@/lib/cookie-bridge";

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

const POPUP_WIDTH = 500;
const POPUP_HEIGHT = 700;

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
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const popupRef = useRef<Window | null>(null);

  useEffect(() => {
    checkExtensionReachable().then(setHasExtension);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  const handleLink = useCallback(async (account: AccountInfo) => {
    setCapturingId(account.id);
    setError(null);

    const isInstagram = account.platform.toUpperCase() === "INSTAGRAM";
    const domain = isInstagram ? "instagram.com" : "tiktok.com";
    const loginUrl = isInstagram
      ? "https://www.instagram.com/accounts/login/"
      : "https://www.tiktok.com/login";
    const required = isInstagram ? INSTAGRAM_REQUIRED : TIKTOK_REQUIRED;

    // Clear existing cookies so user gets a fresh login
    await clearCookiesViaExtension(domain);

    // Open login page in popup
    const left = Math.round(window.screenX + (window.innerWidth - POPUP_WIDTH) / 2);
    const top = Math.round(window.screenY + (window.innerHeight - POPUP_HEIGHT) / 2);

    const popup = window.open(
      loginUrl,
      "link_popup",
      `width=${POPUP_WIDTH},height=${POPUP_HEIGHT},left=${left},top=${top},toolbar=no,menubar=no,location=yes,status=no`,
    );

    if (!popup) {
      setError("Popup blocked. Please allow popups for this site.");
      setCapturingId(null);
      return;
    }

    popupRef.current = popup;

    // Poll for session cookie via extension
    if (pollRef.current) clearInterval(pollRef.current);
    let pollCount = 0;

    pollRef.current = setInterval(async () => {
      pollCount++;

      // Timeout after 5 minutes
      if (pollCount > 300) {
        if (pollRef.current) clearInterval(pollRef.current);
        setCapturingId(null);
        setError("Timed out waiting for login. Please try again.");
        return;
      }

      // Check if popup was closed without logging in
      if (popup.closed && pollCount > 3) {
        // Give a few extra polls after close in case cookies were just set
        if (pollCount > 10) {
          if (pollRef.current) clearInterval(pollRef.current);
          setCapturingId(null);
          return;
        }
      }

      // Ask extension for cookies
      const cookies = await getCookiesFromExtension(domain);
      if (!cookies) return;

      // Check if session cookie exists (means user logged in)
      const hasSession = cookies.some((c) => c.name === "sessionid");
      if (!hasSession) return;

      // Validate all required cookies
      const cookieNames = cookies.map((c) => c.name.toLowerCase());
      const missing = required.filter((r) => !cookieNames.includes(r));
      if (missing.length > 0) return; // Keep polling, not all cookies set yet

      // Stop polling
      if (pollRef.current) clearInterval(pollRef.current);

      // Close popup
      try { popup.close(); } catch { /* ignore */ }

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
    }, 1000);
  }, [toast]);

  const handleDone = () => {
    if (pollRef.current) clearInterval(pollRef.current);
    if (popupRef.current && !popupRef.current.closed) {
      try { popupRef.current.close(); } catch { /* ignore */ }
    }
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
          <div className="flex items-start gap-3 p-4 rounded-lg border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)]">
            <AlertTriangle className="w-5 h-5 text-[var(--color-warning)] mt-0.5 shrink-0" />
            <div>
              <p className="text-sm font-medium text-themed mb-1">
                Cookie Bridge Extension Required
              </p>
              <p className="text-xs text-themed-muted">
                Install the RippleUGC Cookie Bridge extension to link your accounts. It&apos;s a tiny extension. It just allows RippleUGC to read your login sessions.
              </p>
            </div>
          </div>

          <div className="space-y-3 text-sm text-themed-muted">
            <div className="flex items-start gap-3">
              <span className="flex-shrink-0 w-6 h-6 rounded-full bg-[color-mix(in_srgb,var(--link)_10%,transparent)] text-[var(--link)] text-xs font-bold flex items-center justify-center">1</span>
              <div>
                <p>Download and install the Cookie Bridge extension</p>
                <a
                  href="/rippleugc-cookie-bridge.zip"
                  download
                  className="inline-flex items-center gap-1.5 mt-2 px-3 py-1.5 rounded-lg bg-[var(--accent-fill)] text-[var(--accent-fill-label)] text-xs font-medium hover:bg-[var(--color-primary-hover)] transition-colors"
                >
                  <ExternalLink className="w-3 h-3" />
                  Download Extension
                </a>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <span className="flex-shrink-0 w-6 h-6 rounded-full bg-[color-mix(in_srgb,var(--link)_10%,transparent)] text-[var(--link)] text-xs font-bold flex items-center justify-center">2</span>
              <div>
                <p>Install in Chrome:</p>
                <ol className="mt-1 text-xs text-themed-dim space-y-0.5 list-decimal ml-4">
                  <li>Go to <code className="px-1 py-0.5 rounded bg-black/10 dark:bg-black/10 dark:bg-white/10">chrome://extensions</code></li>
                  <li>Enable <strong className="text-themed-muted">Developer mode</strong> (top right)</li>
                  <li>Click <strong className="text-themed-muted">Load unpacked</strong> and select the unzipped folder</li>
                </ol>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <span className="flex-shrink-0 w-6 h-6 rounded-full bg-[color-mix(in_srgb,var(--link)_10%,transparent)] text-[var(--link)] text-xs font-bold flex items-center justify-center">3</span>
              <p>Come back here and click &quot;Link&quot; on each account.</p>
            </div>
          </div>

          <p className="text-xs text-themed-dim">
            Cookies are encrypted with AES-256-GCM and only used by the warmup bot.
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
          Click &quot;Link&quot; on each account. A login window will open. Log in and the session will be captured automatically.
        </p>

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
                    className="flex items-center justify-between p-3 rounded-lg border border-themed surface-secondary"
                  >
                    <div className="flex items-center gap-2">
                      <Instagram className="w-4 h-4 text-instagram" />
                      <span className="text-sm text-themed">@{account.username}</span>
                      {justLinked ? (
                        <CheckCircle className="w-4 h-4 text-[var(--color-success)]" />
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
                      onClick={() => handleLink(account)}
                      isLoading={isCapturing}
                      disabled={capturingId !== null}
                    >
                      {isCapturing ? "Waiting for login..." : isLinked ? "Re-link" : "Link"}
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
                    className="flex items-center justify-between p-3 rounded-lg border border-themed surface-secondary"
                  >
                    <div className="flex items-center gap-2">
                      <TikTokIcon className="w-4 h-4 text-themed" />
                      <span className="text-sm text-themed">@{account.username}</span>
                      {justLinked ? (
                        <CheckCircle className="w-4 h-4 text-[var(--color-success)]" />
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
                      onClick={() => handleLink(account)}
                      isLoading={isCapturing}
                      disabled={capturingId !== null}
                    >
                      {isCapturing ? "Waiting for login..." : isLinked ? "Re-link" : "Link"}
                    </Button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 p-3 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] text-sm text-[var(--color-danger)]">
            <XCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <p className="text-xs text-themed-dim">
          Cookies are encrypted with AES-256-GCM and only used by the warmup bot.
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
