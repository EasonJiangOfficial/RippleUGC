"use client";

import React from "react";
import { ToastContainer } from "./Toast";

/**
 * Mounts the toast container. Mount once inside the ToastProvider.
 */
export function ToastWrapper() {
  return <ToastContainer />;
}
