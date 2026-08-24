"use client";

import React from "react";
import { ToastContainer } from "./Toast";
import { ReadOnlyPreviewNotice } from "@/components/ReadOnlyPreviewNotice";

/**
 * Mounts the toast container. Mount once inside the ToastProvider.
 *
 * Also mounts ReadOnlyPreviewNotice, which renders nothing and installs the one
 * client handler for a write refused by a read-only preview. It lives here
 * rather than in the shell because this component is ALREADY the "mounted
 * exactly once, inside the ToastProvider, on every authenticated surface" slot
 * that handler needs, and the toast layer is what it speaks through.
 */
export function ToastWrapper() {
  return (
    <>
      <ToastContainer />
      <ReadOnlyPreviewNotice />
    </>
  );
}
