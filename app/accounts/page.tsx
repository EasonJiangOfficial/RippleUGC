"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { Badge } from "@/components/ui/Badge";
import { motion } from "framer-motion";
import { Instagram, Trash2, ShieldAlert, Cookie, AlertTriangle, RefreshCw, FolderOpen } from "lucide-react";
import dayjs from "dayjs";
import { useToast } from "@/lib/toast-context";
import relativeTime from "dayjs/plugin/relativeTime";
import { LinkCookiesModal } from "@/components/engagement/LinkCookiesModal";
import { openOAuthPopup } from "@/lib/oauth-popup";

dayjs.extend(relativeTime);

interface Campaign {
  id: string;
  name: string;
  color: string | null;
}

interface ConnectedAccount {
  id: string;
  platform: string;
  username: string;
  platformUserId: string;
  tokenExpiresAt: string | null;
  createdAt: string;
  tokenExpired: boolean;
  tokenExpiresInDays: number | null;
  cookieLinked: boolean;
  cookieExpired: boolean;
  cookieExpiresInDays: number | null;
  campaignId: string | null;
  campaign: Campaign | null;
}

export default function AccountsPage() {
  const searchParams = useSearchParams();
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isDeleting, setIsDeleting] = useState<string | null>(null);
  const [linkingAccountId, setLinkingAccountId] = useState<string | null>(null);
  const toast = useToast();

  useEffect(() => {
    fetchAccounts();
    fetchCampaigns();

    // Show toast from OAuth redirect query params
    const error = searchParams.get("error");
    const detail = searchParams.get("detail");
    const success = searchParams.get("success");

    if (error === "instagram_denied") {
      toast.error("Instagram authorization was denied.");
    } else if (error === "instagram_failed") {
      toast.error(`Instagram connection failed: ${detail ? decodeURIComponent(detail) : "Unknown error"}`);
    } else if (success === "instagram") {
      toast.success("Instagram connected successfully!");
    }

    // Clean up URL params
    if (error || success) {
      window.history.replaceState({}, "", "/accounts");
    }
  }, [searchParams]);

  // Listen for OAuth popup completion
  useEffect(() => {
    const handler = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      if (e.data?.type === "oauth_complete" && e.data?.success) {
        fetchAccounts();
        toast.success(`${e.data.platform === "instagram" ? "Instagram" : "TikTok"} account connected!`);
      }
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, []);

  const fetchAccounts = async () => {
    try {
      const res = await fetch("/api/accounts");
      if (res.ok) {
        const data = await res.json();
        setAccounts(data);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setIsLoading(false);
    }
  };

  const fetchCampaigns = async () => {
    try {
      const res = await fetch("/api/campaigns");
      if (res.ok) {
        const data = await res.json();
        setCampaigns(data);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleCampaignChange = async (accountId: string, campaignId: string) => {
    try {
      const res = await fetch(`/api/accounts/${accountId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campaignId: campaignId || null }),
      });
      if (res.ok) {
        const updated = await res.json();
        setAccounts((prev) =>
          prev.map((a) =>
            a.id === accountId
              ? { ...a, campaignId: updated.campaignId, campaign: updated.campaign }
              : a
          )
        );
        toast.success("Campaign assignment updated");
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || "Failed to update campaign");
      }
    } catch {
      toast.error("Failed to update campaign");
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Are you sure you want to disconnect this account?")) return;
    setIsDeleting(id);
    try {
      const res = await fetch(`/api/accounts/${id}`, { method: "DELETE" });
      if (res.ok) {
        setAccounts((prev) => prev.filter((a) => a.id !== id));
        toast.success("Account disconnected");
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || "Failed to disconnect account");
      }
    } catch {
      toast.error("Failed to disconnect account");
    } finally {
      setIsDeleting(null);
    }
  };

  const handleDisableBotCookies = async (accountId: string) => {
    if (!confirm("Disable the auto warmup scroll bot for this account? This will clear the stored cookies.")) return;
    try {
      const res = await fetch(`/api/accounts/${accountId}/cookies`, { method: "DELETE" });
      if (res.ok) fetchAccounts();
    } catch (err) {
      console.error(err);
    }
  };

  const handleCookiesLinked = () => {
    setLinkingAccountId(null);
    fetchAccounts(); // refresh to show updated cookie status
  };

  if (isLoading) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-black dark:text-white">
            Connected Accounts
          </h1>
          <p className="mt-2 text-themed-muted">
            Manage your social media channels for auto-posting.
          </p>
        </div>
        <div className="flex gap-3">
          <Button
            data-tutorial="connect-instagram"
            variant="ghost"
            className="bg-gradient-to-tr from-blue-500/20 to-orange-400/20 hover:from-blue-500/30 hover:to-orange-400/30 border border-themed"
            onClick={() => (openOAuthPopup("/api/oauth/instagram"))}
          >
            <Instagram className="mr-2 h-4 w-4" />
            Connect Instagram
          </Button>
          <Button
            data-tutorial="connect-tiktok"
            variant="ghost"
            className="bg-black/40 hover:bg-black/60 border border-themed"
            onClick={() => (openOAuthPopup("/api/oauth/tiktok"))}
          >
            <svg className="mr-2 h-4 w-4 fill-current" viewBox="0 0 448 512" xmlns="http://www.w3.org/2000/svg">
               <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z"/>
            </svg>
            Connect TikTok
          </Button>
        </div>
      </div>

      {/* Cookie expiry warnings */}
      {accounts.some((a) => a.cookieExpired) && (
        <div className="flex items-center gap-3 p-4 rounded-xl border border-red-500/30 bg-red-500/10 text-red-400">
          <AlertTriangle className="h-5 w-5 flex-shrink-0" />
          <div>
            <p className="font-medium">Browser session expired</p>
            <p className="text-sm text-red-400/80">
              One or more accounts have expired browser cookies. Re-link them to keep the engagement bot running.
            </p>
          </div>
        </div>
      )}
      {accounts.some((a) => a.cookieLinked && !a.cookieExpired && a.cookieExpiresInDays !== null && a.cookieExpiresInDays <= 7) && (
        <div className="flex items-center gap-3 p-4 rounded-xl border border-yellow-500/30 bg-yellow-500/10 text-yellow-400">
          <AlertTriangle className="h-5 w-5 flex-shrink-0" />
          <div>
            <p className="font-medium">Browser session expiring soon</p>
            <p className="text-sm text-yellow-400/80">
              One or more accounts have browser cookies expiring within 7 days. Re-link them to avoid interruption.
            </p>
          </div>
        </div>
      )}

      <div data-tutorial="accounts-list" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {accounts.length === 0 ? (
          <div className="col-span-full py-12 text-center text-themed-dim border border-dashed border-themed rounded-2xl glass-panel">
            <p>No accounts connected yet. Connect an account to get started.</p>
          </div>
        ) : (
          accounts.map((account, i) => (
            <motion.div
              key={account.id}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ delay: i * 0.1 }}
            >
              <GlassCard className="h-full flex flex-col pt-8">
                <div className="flex justify-between items-start mb-4">
                  <div className={`p-3 rounded-xl bg-black/5 dark:bg-white/5 border border-themed ${account.platform.toUpperCase() === "INSTAGRAM" ? "text-blue-400" : "text-themed"}`}>
                    {account.platform.toUpperCase() === "INSTAGRAM" ? (
                      <Instagram className="h-6 w-6" />
                    ) : (
                      <svg className="h-6 w-6 fill-current" viewBox="0 0 448 512" xmlns="http://www.w3.org/2000/svg">
                         <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z"/>
                      </svg>
                    )}
                  </div>

                  <div className="flex flex-col items-end gap-1">
                    {account.tokenExpired && account.platform.toUpperCase() !== "TIKTOK" && (
                      <Badge variant="error" className="animate-pulse">
                        <ShieldAlert className="w-3 h-3 mr-1" />
                        Token Expired
                      </Badge>
                    )}
                    {!account.tokenExpired && account.tokenExpiresInDays !== null && account.tokenExpiresInDays < 7 && account.platform.toUpperCase() !== "TIKTOK" && (
                      <Badge variant="warning">
                        Expires in {account.tokenExpiresInDays}d
                      </Badge>
                    )}
                    {(!account.tokenExpired && (account.tokenExpiresInDays === null || account.tokenExpiresInDays >= 7)) || account.platform.toUpperCase() === "TIKTOK" ? (
                      <Badge variant="success">Active</Badge>
                    ) : null}
                  </div>
                </div>

                <div className="flex-1">
                  <h3 className="text-xl font-bold text-themed">@{account.username || account.platformUserId}</h3>
                  <p className="text-sm text-themed-muted mt-1">{account.platform.charAt(0) + account.platform.slice(1).toLowerCase()}</p>
                </div>

                {/* Campaign selector */}
                <div className="mt-4 p-3 rounded-lg bg-black/5 dark:bg-white/5 border border-themed">
                  <div className="flex items-center gap-2 mb-2">
                    <FolderOpen className="w-4 h-4 text-themed-muted" />
                    <span className="text-xs font-medium text-themed-muted">Campaign</span>
                  </div>
                  <select
                    value={account.campaignId ?? ""}
                    onChange={(e) => handleCampaignChange(account.id, e.target.value)}
                    className="w-full h-8 px-2 text-sm rounded-md bg-black/5 dark:bg-white/5 border border-themed text-themed focus:outline-none focus:ring-1 focus:ring-blue-500"
                  >
                    <option value="">No campaign</option>
                    {campaigns.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Auto warmup scroll bot status */}
                <div className="mt-4 p-3 rounded-lg bg-black/5 dark:bg-white/5 border border-themed">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Cookie className="w-4 h-4 text-themed-muted" />
                      <span className="text-xs font-medium text-themed-muted">Auto Warmup Scroll Bot</span>
                    </div>
                    {account.cookieExpired ? (
                      <Badge variant="error" className="text-xs animate-pulse">Expired</Badge>
                    ) : account.cookieLinked ? (
                      account.cookieExpiresInDays !== null && account.cookieExpiresInDays <= 7 ? (
                        <Badge variant="warning" className="text-xs">Expires in {account.cookieExpiresInDays}d</Badge>
                      ) : (
                        <Badge variant="success" className="text-xs">Linked</Badge>
                      )
                    ) : (
                      <Badge variant="default" className="text-xs">Not linked</Badge>
                    )}
                  </div>
                  <div className="flex gap-2 mt-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="flex-1 h-7 text-xs border border-themed hover:bg-white/10"
                      onClick={() => setLinkingAccountId(account.id)}
                    >
                      {account.cookieLinked ? "Re-link Browser Session" : "Link Browser Session"}
                    </Button>
                    {account.cookieLinked && !account.cookieExpired && (
                      <Button
                        variant="danger"
                        size="sm"
                        className="h-7 text-xs px-3"
                        onClick={() => handleDisableBotCookies(account.id)}
                      >
                        Disable
                      </Button>
                    )}
                  </div>
                </div>

                <div className="mt-4 pt-4 border-t border-themed flex justify-between items-center">
                  <span className="text-xs text-themed-dim">
                    Connected {dayjs(account.createdAt).format("MMM D")}
                  </span>
                  {account.tokenExpired ? (
                    <Button
                      size="sm"
                      className="h-8 px-3"
                      onClick={() => (openOAuthPopup(`/api/oauth/${account.platform.toLowerCase()}`))}
                    >
                      <RefreshCw className="w-4 h-4 mr-1.5" />
                      Reconnect
                    </Button>
                  ) : (
                    <Button
                      variant="danger"
                      size="sm"
                      className="h-8 px-3"
                      onClick={() => handleDelete(account.id)}
                      isLoading={isDeleting === account.id}
                    >
                      <Trash2 className="w-4 h-4 mr-1.5" />
                      Disconnect
                    </Button>
                  )}
                </div>
              </GlassCard>
            </motion.div>
          ))
        )}
      </div>

      {linkingAccountId && (
        <LinkCookiesModal
          accountId={linkingAccountId}
          platform={accounts.find((a) => a.id === linkingAccountId)?.platform ?? "INSTAGRAM"}
          onClose={() => setLinkingAccountId(null)}
          onSuccess={handleCookiesLinked}
        />
      )}

    </div>
  );
}
