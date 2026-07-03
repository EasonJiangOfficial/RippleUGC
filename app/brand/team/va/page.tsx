"use client";

/**
 * Brand leader — VA management page. Invite VA staff + assign org creators.
 * Renders inside the /brand layout guard (brand owner/manager only); the
 * assignment API additionally enforces owner-only + org scoping server-side.
 */
import { VaManager } from "@/components/va/VaManager";

export default function BrandVaPage() {
  return <VaManager inviteEndpoint="/api/brand/team" />;
}
