"use client";

import React, { useCallback, useState } from "react";
import { ToastContainer } from "./Toast";
import { ErrorReportModal } from "./ErrorReportModal";
import type { ToastItem } from "@/lib/toast-context";

/**
 * Combines the toast container and error report modal.
 * Mount once inside the ToastProvider.
 */
export function ToastWrapper() {
  const [reportingToast, setReportingToast] = useState<ToastItem | null>(null);

  const handleReport = useCallback((toast: ToastItem) => {
    setReportingToast(toast);
  }, []);

  const handleCloseReport = useCallback(() => {
    setReportingToast(null);
  }, []);

  return (
    <>
      <ToastContainer onReport={handleReport} />
      <ErrorReportModal toast={reportingToast} onClose={handleCloseReport} />
    </>
  );
}
