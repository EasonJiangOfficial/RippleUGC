import { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: "How RippleUGC collects, uses, and protects your personal information.",
  alternates: {
    canonical: "https://rippleugc.com/privacy",
  },
  openGraph: {
    title: "Privacy Policy - RippleUGC",
    description: "How RippleUGC collects, uses, and protects your personal information.",
    url: "https://rippleugc.com/privacy",
  },
};

export default function PrivacyPolicyPage() {
  return (
    <div className="min-h-screen bg-white dark:bg-[var(--background)]">
      {/* Header */}
      <header className="border-b border-gray-200 dark:border-gray-800 py-6">
        <div className="max-w-3xl mx-auto px-6">
          <Link href="/" className="text-sm text-[var(--color-primary)] hover:text-[var(--color-primary-hover)] transition-colors">
            &larr; Back to RippleUGC
          </Link>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-6 py-16">
        <h1 className="text-3xl sm:text-4xl font-bold text-themed mb-2">Privacy Policy</h1>
        <p className="text-sm text-themed-muted mb-12">Last updated: October 4, 2026</p>

        <div className="prose prose-gray max-w-none space-y-8 text-themed-muted leading-relaxed">

          <section>
            <h2 className="text-xl font-semibold text-themed mb-3">1. Introduction</h2>
            <p>
              RippleUGC (&quot;we,&quot; &quot;our,&quot; or &quot;us&quot;) operates the RippleUGC platform
              (the &quot;Service&quot;). This Privacy Policy explains how we collect, use, disclose, and
              safeguard your information when you use our Service. By using RippleUGC, you agree to the
              collection and use of information in accordance with this policy.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-themed mb-3">2. Information We Collect</h2>

            <h3 className="text-lg font-medium text-themed mt-4 mb-2">2.1 Information You Provide</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>Account Information:</strong> Name, email address, and password when you create an account.</li>
              <li><strong>Profile Information:</strong> Profile picture and display name you choose to provide.</li>
              <li><strong>Payment Information:</strong> Billing details processed securely through Stripe. We do not store your full credit card numbers on our servers.</li>
              <li><strong>Content:</strong> Videos, captions, scripts, hashtags, and other content you upload or create through the Service.</li>
              <li><strong>Communications:</strong> Messages you send us through contact forms or support channels.</li>
            </ul>

            <h3 className="text-lg font-medium text-themed mt-4 mb-2">2.2 Information from Third-Party Platforms</h3>
            <p>When you connect your social media accounts, we collect:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>Instagram:</strong> Your Instagram username, user ID, and OAuth access tokens. We use the Instagram Business Login API and Content Publishing API to schedule and publish posts on your behalf.</li>
              <li><strong>TikTok:</strong> Your TikTok username, open ID, and OAuth access tokens. We use the TikTok Content Posting API to publish videos on your behalf.</li>
              <li><strong>YouTube:</strong> Your YouTube channel name, channel ID, and OAuth access tokens. We use the YouTube Data API to upload the videos you schedule to your channel, with the title and privacy setting you choose.</li>
              <li><strong>Google Drive:</strong> If you connect Google Drive, we get read-only access. We read and download only the video files in the folder you select, so they can be scheduled as posts.</li>
              <li><strong>Post Analytics:</strong> View counts, like counts, and comment counts from your published posts for analytics purposes.</li>
            </ul>

            <h3 className="text-lg font-medium text-themed mt-4 mb-2">2.3 Google user data (Google Drive and YouTube)</h3>
            <p>
              RippleUGC&apos;s use and transfer of information received from Google APIs to any other app adheres to the{" "}
              <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noopener noreferrer" className="text-[var(--color-primary)] underline">Google API Services User Data Policy</a>,
              including the Limited Use requirements.
            </p>
            <ul className="list-disc pl-6 space-y-1 mt-2">
              <li><strong>What we access:</strong> with Google Drive, read-only access to the files in the folder you select. With YouTube, permission to upload the videos you schedule to your channel.</li>
              <li><strong>How we use it:</strong> only to provide the features you turn on: importing videos from your Drive folder and publishing your scheduled videos to YouTube. We never modify or delete your Drive files or read anything outside the folder you select, and we do not read, edit, or delete other content on your YouTube channel.</li>
              <li><strong>What we do not do:</strong> we do not sell Google user data, use it for advertising, use it to train AI or machine-learning models, or let humans read it, except with your consent, for security, or where the law requires it.</li>
              <li><strong>Sharing:</strong> Google user data is shared only with the service providers that run these features (see Section 4), and only to provide them.</li>
              <li><strong>Storage and deletion:</strong> OAuth tokens are encrypted at rest (Section 5). If you remove a YouTube account or a Google Drive folder in Ripple, we delete the related tokens. If you delete your account, your data is deleted as described in Section 6.</li>
              <li>
                <strong>Revoking access:</strong> you can revoke Ripple&apos;s access to your Google account at any time at{" "}
                <a href="https://myaccount.google.com/permissions" target="_blank" rel="noopener noreferrer" className="text-[var(--color-primary)] underline">myaccount.google.com/permissions</a>.
              </li>
              <li>
                <strong>YouTube:</strong> by connecting YouTube you agree to the{" "}
                <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer" className="text-[var(--color-primary)] underline">YouTube Terms of Service</a>.
                YouTube data is also subject to the{" "}
                <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer" className="text-[var(--color-primary)] underline">Google Privacy Policy</a>.
              </li>
            </ul>

            <h3 className="text-lg font-medium text-themed mt-4 mb-2">2.4 Information Collected Automatically</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>Usage Data:</strong> Pages visited, features used, and actions taken within the Service.</li>
              <li><strong>Device Information:</strong> Browser type, operating system, and device identifiers.</li>
              <li><strong>Log Data:</strong> IP address, access times, and referring URLs.</li>
              <li><strong>Cookies:</strong> Session cookies for authentication and preferences. See Section 7 for details.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-themed mb-3">3. How We Use Your Information</h2>
            <p>We use the information we collect to:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>Provide, maintain, and improve the Service.</li>
              <li>Schedule and publish content to your connected social media accounts.</li>
              <li>Display analytics and performance metrics for your posts.</li>
              <li>Process payments and manage your subscription.</li>
              <li>Send you transactional emails (e.g., post failure notifications, account alerts).</li>
              <li>Respond to your support requests and communications.</li>
              <li>Detect, prevent, and address technical issues and security threats.</li>
              <li>Comply with legal obligations.</li>
            </ul>
            <p className="mt-2">
              We do <strong>not</strong> sell your personal information to third parties. We do <strong>not</strong> use
              your content for advertising purposes.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-themed mb-3">4. How We Share Your Information</h2>
            <p>We may share your information with:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>Social Media Platforms:</strong> Instagram, TikTok, YouTube, and Facebook receive your content when you schedule posts. This is the core function of the Service.</li>
              <li><strong>Service Providers:</strong> We use third-party services to operate the platform:
                <ul className="list-disc pl-6 mt-1 space-y-1">
                  <li><strong>Supabase</strong>: Database and file storage hosting.</li>
                  <li><strong>Stripe</strong>: Payment processing.</li>
                  <li><strong>Post for Me</strong>: Publishing scheduled posts to your connected Instagram, TikTok, YouTube, and Facebook accounts.</li>
                  <li><strong>Groq</strong>: Audio transcription of inspiration videos (only when you explicitly request a transcript).</li>
                  <li><strong>Redis/BullMQ</strong>: Job scheduling infrastructure.</li>
                  <li><strong>SMTP Provider</strong>: Transactional email delivery.</li>
                </ul>
              </li>
              <li><strong>AI apps you connect:</strong> If you connect Claude or ChatGPT, the data you ask for is sent to that app under its own terms.</li>
              <li><strong>Legal Requirements:</strong> We may disclose information if required by law, regulation, legal process, or governmental request.</li>
              <li><strong>Business Transfers:</strong> In connection with a merger, acquisition, or sale of assets, your information may be transferred.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-themed mb-3">5. Data Storage and Security</h2>
            <ul className="list-disc pl-6 space-y-1">
              <li>Your data is stored on servers hosted by Supabase (PostgreSQL database and file storage).</li>
              <li>OAuth access tokens for connected social media accounts are encrypted at rest using AES-256 encryption before being stored in the database.</li>
              <li>All data transmitted between your browser and our servers is encrypted using TLS/HTTPS.</li>
              <li>Video files you upload are stored in secure cloud storage with access controlled by signed, time-limited URLs.</li>
              <li>Passwords are hashed using bcrypt and are never stored in plaintext.</li>
              <li>We implement access controls so that only authenticated users can access their own data.</li>
            </ul>
            <p className="mt-2">
              While we implement commercially reasonable security measures, no method of electronic storage
              or transmission is 100% secure. We cannot guarantee absolute security.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-themed mb-3">6. Data Retention &amp; Deletion</h2>
            <ul className="list-disc pl-6 space-y-1">
              <li>We retain your account information for as long as your account is active.</li>
              <li>Uploaded videos are retained until you delete them or your account is closed.</li>
              <li>Post analytics data is retained for the lifetime of your account.</li>
              <li>If you delete your account, we will delete your personal data within 30 days, except where retention is required by law or for legitimate business purposes (e.g., fraud prevention, financial records).</li>
              <li>Aggregated, anonymized data that cannot identify you may be retained indefinitely for analytics.</li>
            </ul>
            <p className="mt-3 font-semibold">How to delete your Instagram data from RippleUGC:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>
                <strong>Revoke from Instagram:</strong> Open Instagram &rarr; Settings &rarr; Apps and websites &rarr; Active &rarr; find RippleUGC &rarr; Remove. Meta automatically notifies us, and we delete all Instagram-related data we hold for your account (encrypted access tokens, fetched post metadata, per-post metrics) within 30 days.
              </li>
              <li>
                <strong>Email request:</strong> Email{" "}
                <a href="mailto:privacy@rippleugc.com" className="text-[var(--color-primary)] hover:underline">privacy@rippleugc.com</a>{" "}
                with the subject "Data Deletion Request" and your account email.
              </li>
              <li>
                <strong>Status:</strong> Track the status of a deletion request at{" "}
                <Link href="/data-deletion-status" className="text-[var(--color-primary)] hover:underline">/data-deletion-status</Link>.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-themed mb-3">7. Cookies</h2>
            <p>We use the following types of cookies:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>Essential Cookies:</strong> Required for authentication and session management. These cannot be disabled.</li>
              <li><strong>OAuth State Cookies:</strong> Short-lived cookies (10 minutes) used during the social media account connection process to prevent cross-site request forgery (CSRF) attacks.</li>
            </ul>
            <p className="mt-2">
              We do not use advertising cookies, tracking pixels, or third-party analytics cookies.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-themed mb-3">8. Your Rights</h2>
            <p>Depending on your jurisdiction, you may have the following rights:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>Access:</strong> Request a copy of the personal data we hold about you.</li>
              <li><strong>Correction:</strong> Request that we correct inaccurate or incomplete data.</li>
              <li><strong>Deletion:</strong> Request that we delete your personal data.</li>
              <li><strong>Portability:</strong> Request your data in a structured, machine-readable format.</li>
              <li><strong>Objection:</strong> Object to processing of your personal data.</li>
              <li><strong>Withdraw Consent:</strong> Where processing is based on consent, you may withdraw it at any time.</li>
            </ul>
            <p className="mt-2">
              To exercise any of these rights, contact us at <strong>privacy@rippleugc.com</strong>.
              We will respond to your request within 30 days.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-themed mb-3">9. California Privacy Rights (CCPA)</h2>
            <p>If you are a California resident, you have additional rights under the California Consumer Privacy Act (CCPA):</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>The right to know what personal information is collected and how it is used.</li>
              <li>The right to request deletion of your personal information.</li>
              <li>The right to opt out of the sale of personal information. Note: we do <strong>not</strong> sell personal information.</li>
              <li>The right to non-discrimination for exercising your privacy rights.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-themed mb-3">10. European Privacy Rights (GDPR)</h2>
            <p>
              If you are located in the European Economic Area (EEA) or United Kingdom, we process your
              personal data on the following legal bases:
            </p>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>Contract:</strong> Processing necessary to provide the Service you requested.</li>
              <li><strong>Legitimate Interest:</strong> Processing for analytics, security, and service improvement.</li>
              <li><strong>Consent:</strong> Processing based on your explicit consent (e.g., connecting social media accounts).</li>
              <li><strong>Legal Obligation:</strong> Processing required to comply with applicable law.</li>
            </ul>
            <p className="mt-2">
              You may lodge a complaint with your local data protection authority if you believe your
              rights have been violated.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-themed mb-3">11. Children&apos;s Privacy</h2>
            <p>
              The Service is not directed to individuals under the age of 16. We do not knowingly collect
              personal information from children under 16. If we learn that we have collected personal
              information from a child under 16, we will take steps to delete that information promptly.
              If you believe a child has provided us with personal data, please contact us at
              <strong> privacy@rippleugc.com</strong>.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-themed mb-3">12. Third-Party Links</h2>
            <p>
              The Service may contain links to third-party websites or services (e.g., Instagram, TikTok,
              Stripe). We are not responsible for the privacy practices of these third parties. We
              encourage you to read their privacy policies.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-themed mb-3">13. Changes to This Policy</h2>
            <p>
              We may update this Privacy Policy from time to time. We will notify you of material changes
              by posting the updated policy on this page and updating the &quot;Last updated&quot; date. Your
              continued use of the Service after changes constitutes acceptance of the updated policy.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-themed mb-3">14. Contact Us</h2>
            <p>If you have questions about this Privacy Policy, please contact us at:</p>
            <ul className="list-none pl-0 mt-2 space-y-1">
              <li><strong>Email:</strong> privacy@rippleugc.com</li>
              <li><strong>Website:</strong> https://rippleugc.com</li>
            </ul>
          </section>

        </div>
      </main>
    </div>
  );
}
