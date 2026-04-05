"use client";

import { useState, useEffect, useCallback } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { AlertTriangle, Instagram, ExternalLink, CheckCircle, XCircle } from "lucide-react";
import { useToast } from "@/lib/toast-context";
import { isExtensionAvailable } from "@/lib/cookie-bridge";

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

  useEffect(() => {
    setHasExtension(isExtensionAvailable());
  }, []);

  // Listen for postMessage from the link popup
  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      if (event.data?.type !== "cookie_link_complete") return;

      const { accountId, cookies } = event.data;
      if (!accountId || !cookies?.length) return;

      // Save cookies to API
      try {
        const res = await fetch(`/api/accounts/${accountId}/cookies`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cookies }),
        });

        if (!res.ok) {
          const data = await res.json().catch(() => ({ error: "Save failed" }));
          setError(data.error ?? "Failed to save cookies");
          setCapturingId(null);
          return;
        }

        const account = accounts.find((a) => a.id === accountId);
        setLinkedIds((prev) => new Set([...prev, accountId]));
        toast.success(`@${account?.username ?? "account"} linked!`);
      } catch {
        setError("Network error. Please try again.");
      }

      setCapturingId(null);
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [accounts, toast]);

  const handleLink = useCallback((account: AccountInfo) => {
    setCapturingId(account.id);
    setError(null);

    const left = Math.round(window.screenX + (window.innerWidth - POPUP_WIDTH) / 2);
    const top = Math.round(window.screenY + (window.innerHeight - POPUP_HEIGHT) / 2);

    const popup = window.open(
      `/api/engagement/link-popup?platform=${account.platform}&accountId=${account.id}`,
      "link_popup",
      `width=${POPUP_WIDTH},height=${POPUP_HEIGHT},left=${left},top=${top},toolbar=no,menubar=no,location=yes,status=no`,
    );

    if (!popup) {
      setError("Popup blocked. Please allow popups for this site.");
      setCapturingId(null);
      return;
    }

    // Monitor popup close without successful link
    const checkClosed = setInterval(() => {
      if (popup.closed) {
        clearInterval(checkClosed);
        // Give a moment for the postMessage to arrive
        setTimeout(() => {
          setCapturingId((current) => {
            if (current === account.id) return null;
            return current;
          });
        }, 1000);
      }
    }, 500);
  }, []);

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
                Install the RippleUGC Cookie Bridge extension to link your accounts. It&apos;s a tiny extension — it just allows RippleUGC to read your login sessions.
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
                <p>Install in Chrome:</p>
                <ol className="mt-1 text-xs text-themed-dim space-y-0.5 list-decimal ml-4">
                  <li>Go to <code className="px-1 py-0.5 rounded bg-white/10">chrome://extensions</code></li>
                  <li>Enable <strong className="text-themed-muted">Developer mode</strong> (top right)</li>
                  <li>Click <strong className="text-themed-muted">Load unpacked</strong> and select the unzipped folder</li>
                </ol>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <span className="flex-shrink-0 w-6 h-6 rounded-full bg-blue-600/10 text-blue-500 text-xs font-bold flex items-center justify-center">3</span>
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
          Click &quot;Link&quot; on each account. A login window will open — log into that account and the session will be captured automatically.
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
          <div className="flex items-start gap-2 p-3 rounded-lg border border-red-500/30 bg-red-500/10 text-sm text-red-400">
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
