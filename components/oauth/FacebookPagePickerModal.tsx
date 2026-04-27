"use client";

import { useCallback, useEffect, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { Instagram, XCircle, Facebook } from "lucide-react";
import { useToast } from "@/lib/toast-context";

interface FacebookPage {
  pageId: string;
  pageName: string;
  igBusinessAccountId: string;
}

interface PagesResponse {
  pages: FacebookPage[];
}

export interface FacebookPagePickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  campaignId?: string | null;
}

export function FacebookPagePickerModal({
  isOpen,
  onClose,
  onSuccess,
  campaignId,
}: FacebookPagePickerModalProps) {
  const toast = useToast();
  const [pages, setPages] = useState<FacebookPage[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connectingId, setConnectingId] = useState<string | null>(null);

  const fetchPages = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/oauth/facebook/pages");
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(data.error ?? "Failed to load Facebook Pages.");
        setPages([]);
        return;
      }
      const data = (await res.json()) as PagesResponse;
      setPages(Array.isArray(data.pages) ? data.pages : []);
    } catch {
      setError("Network error while loading Facebook Pages.");
      setPages([]);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    fetchPages();
  }, [isOpen, fetchPages]);

  const handleConnect = useCallback(
    async (page: FacebookPage) => {
      setConnectingId(page.pageId);
      setError(null);
      try {
        const res = await fetch("/api/oauth/facebook/select-page", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pageId: page.pageId,
            igBusinessAccountId: page.igBusinessAccountId,
            campaignId: campaignId ?? null,
          }),
        });

        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          setError(data.error ?? "Failed to connect this Instagram account.");
          return;
        }

        // Use the IG username from the response, not the FB Page name.
        const body = (await res.json().catch(() => ({}))) as {
          account?: { username?: string };
        };
        const username = body.account?.username ?? page.pageName;
        toast.success(`Connected @${username}`);
        onSuccess();
      } catch {
        setError("Network error. Please try again.");
      } finally {
        setConnectingId(null);
      }
    },
    [campaignId, onSuccess, toast],
  );

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Choose your Instagram account">
      <div className="space-y-4">
        <p className="text-sm text-themed-muted">
          We found multiple Facebook Pages with linked Instagram Business accounts. Pick which one to connect.
        </p>

        {isLoading ? (
          <div className="flex items-center justify-center py-12">
            <Spinner size="lg" />
          </div>
        ) : pages.length === 0 && !error ? (
          <div className="flex items-start gap-3 p-4 rounded-lg border border-amber-500/30 bg-amber-500/10">
            <Facebook className="w-5 h-5 text-amber-400 mt-0.5 shrink-0" />
            <div>
              <p className="text-sm font-medium text-themed mb-1">No eligible Pages found</p>
              <p className="text-xs text-themed-muted">
                None of your Facebook Pages have an Instagram Business account linked. Link them in Instagram settings first, then try again.
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-2 max-h-[60vh] overflow-y-auto">
            {pages.map((page) => {
              const isConnecting = connectingId === page.pageId;
              return (
                <div
                  key={page.pageId}
                  className="flex items-center justify-between gap-3 p-3 rounded-lg border border-themed surface-secondary"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="w-10 h-10 shrink-0 rounded-full surface-secondary border border-themed flex items-center justify-center">
                      <Instagram className="w-5 h-5 text-pink-500" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-themed truncate">
                        {page.pageName}
                      </p>
                      <p className="text-xs text-themed-dim truncate">
                        IG ID: {page.igBusinessAccountId}
                      </p>
                    </div>
                  </div>
                  <Button
                    variant="primary"
                    size="sm"
                    className="h-8 text-xs shrink-0"
                    onClick={() => handleConnect(page)}
                    isLoading={isConnecting}
                    disabled={connectingId !== null}
                  >
                    {isConnecting ? "Connecting..." : "Connect"}
                  </Button>
                </div>
              );
            })}
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 p-3 rounded-lg border border-red-500/30 bg-red-500/10 text-sm text-red-400">
            <XCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex justify-end pt-2">
          <Button variant="ghost" className="border border-themed" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Modal>
  );
}
