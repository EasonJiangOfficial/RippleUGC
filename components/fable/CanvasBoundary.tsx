"use client";

/**
 * Tiny error boundary for the WebGL islands: if a canvas throws (no WebGL,
 * context creation failure), the page quietly falls back to its ink
 * background / CSS underlay instead of crashing the route.
 */

import { Component, type ReactNode } from "react";

interface CanvasBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
}

interface CanvasBoundaryState {
  failed: boolean;
}

export class CanvasBoundary extends Component<CanvasBoundaryProps, CanvasBoundaryState> {
  constructor(props: CanvasBoundaryProps) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError(): CanvasBoundaryState {
    return { failed: true };
  }

  render() {
    if (this.state.failed) return this.props.fallback ?? null;
    return this.props.children;
  }
}
