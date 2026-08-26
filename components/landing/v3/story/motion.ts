"use client";

import { useEffect, useRef, useState } from "react";

/** True when the OS asks for less motion. Live — updates if the user flips it. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReduced(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);
  return reduced;
}

/** True while `ref` intersects the viewport. Used to gate every rAF loop here. */
export function useInView<T extends Element>(
  ref: React.RefObject<T | null>,
  { once = false, threshold = 0 }: { once?: boolean; threshold?: number } = {}
): boolean {
  const [inView, setInView] = useState(false);
  const doneRef = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (once && doneRef.current) return;
        setInView(entry.isIntersecting);
        if (once && entry.isIntersecting) doneRef.current = true;
      },
      { threshold }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, once, threshold]);
  return inView;
}

/** Desktop-only interactions (the testimonial flip). Owner: mobile is display-only. */
export function useIsDesktop(): boolean {
  const [desktop, setDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px) and (pointer: fine)");
    const apply = () => setDesktop(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);
  return desktop;
}
