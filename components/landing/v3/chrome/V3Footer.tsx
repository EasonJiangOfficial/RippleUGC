"use client";

import Link from "next/link";
import { scrollToId } from "./scrollToId";

/**
 * v3 footer — the same links and legal details as the footer in
 * `app/page.tsx`, restyled for the deep-ocean palette.
 *
 * DROPPED ON PURPOSE: `#features` and `#how-it-works`. The v3 page has no
 * such sections (the features are shots 8–18 of the film), so those anchors
 * would be dead links. Everything else — Pricing, Contact, Privacy, Terms,
 * the tagline and the copyright line — is carried over unchanged.
 *
 * Contact is a modal on the current page, so the handler stays with the
 * page. Without `onContact` the item is not rendered rather than rendered
 * dead.
 */
export function V3Footer({ onContact }: { onContact?: () => void }) {
  const link =
    "text-[#9fc0d0] hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7ec8e8] focus-visible:ring-offset-2 focus-visible:ring-offset-[#04141f] rounded-sm";

  return (
    <footer className="bg-[#04141f] border-t border-white/10 py-16 text-[#9fc0d0]">
      <div className="w-[90vw] max-w-[1400px] mx-auto">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-8 md:gap-12">
          <div className="col-span-2 md:col-span-1">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-white.webp"
              alt="RippleUGC"
              className="h-8 mb-4 w-auto"
              width={1353}
              height={341}
            />
            <p className="text-sm max-w-xs">Automate your UGC content workflow.</p>
          </div>

          <div>
            <h4 className="text-sm font-semibold text-white uppercase tracking-wider mb-4">
              Product
            </h4>
            <ul className="space-y-2 text-sm">
              <li>
                <a href="#pricing" onClick={e => scrollToId("pricing", e)} className={link}>
                  Pricing
                </a>
              </li>
              <li>
                <Link href="/register" className={link}>
                  Sign up
                </Link>
              </li>
              <li>
                <Link href="/login" className={link}>
                  Log in
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h4 className="text-sm font-semibold text-white uppercase tracking-wider mb-4">
              Company
            </h4>
            <ul className="space-y-2 text-sm">
              {onContact && (
                <li>
                  <button type="button" onClick={onContact} className={link}>
                    Contact
                  </button>
                </li>
              )}
            </ul>
          </div>

          <div>
            <h4 className="text-sm font-semibold text-white uppercase tracking-wider mb-4">
              Legal
            </h4>
            <ul className="space-y-2 text-sm">
              <li>
                <a href="/privacy" className={link}>
                  Privacy Policy
                </a>
              </li>
              <li>
                <a href="/terms" className={link}>
                  Terms of Service
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="border-t border-white/10 mt-12 pt-8 text-center">
          <p className="text-sm">
            &copy; {new Date().getFullYear()} RippleUGC. All rights reserved.
          </p>
        </div>
      </div>
    </footer>
  );
}

export default V3Footer;
