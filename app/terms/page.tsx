import { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Terms of Service",
  description: "Terms and conditions for using the RippleUGC platform.",
  alternates: {
    canonical: "https://rippleugc.com/terms",
  },
  openGraph: {
    title: "Terms of Service - RippleUGC",
    description: "Terms and conditions for using the RippleUGC platform.",
    url: "https://rippleugc.com/terms",
  },
};

export default function TermsOfServicePage() {
  return (
    <div className="min-h-screen bg-white dark:bg-[var(--background)]">
      {/* Header */}
      <header className="border-b border-gray-200 dark:border-gray-800 py-6">
        <div className="max-w-3xl mx-auto px-6">
          <Link href="/" className="text-sm text-[var(--link)] hover:text-[var(--link)] transition-colors">
            &larr; Back to RippleUGC
          </Link>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-6 py-16">
        <h1 className="text-3xl sm:text-4xl font-bold text-gray-900 dark:text-gray-100 mb-2">Terms of Service</h1>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-12">Last updated: July 25, 2026</p>

        <div className="prose prose-gray max-w-none space-y-8 text-gray-700 dark:text-gray-300 leading-relaxed">

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">1. Acceptance of Terms</h2>
            <p>
              By accessing or using the RippleUGC platform (&quot;Service&quot;), operated by RippleUGC
              (&quot;we,&quot; &quot;our,&quot; or &quot;us&quot;), you agree to be bound by these Terms
              of Service (&quot;Terms&quot;). If you do not agree to these Terms, you may not use the Service.
            </p>
            <p>
              We reserve the right to update these Terms at any time. Material changes will be communicated
              via the Service or email. Your continued use after changes constitutes acceptance.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">2. Eligibility</h2>
            <ul className="list-disc pl-6 space-y-1">
              <li>You must be at least 16 years of age to use the Service.</li>
              <li>If you are between 16 and 18, you must have your parent or guardian&apos;s consent.</li>
              <li>You must provide accurate, complete, and current information when creating an account.</li>
              <li>You are responsible for maintaining the security of your account credentials.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">3. Description of Service</h2>
            <p>
              RippleUGC is a content scheduling and management platform that allows users to:
            </p>
            <ul className="list-disc pl-6 space-y-1">
              <li>Upload and store video content.</li>
              <li>Schedule and automatically publish videos to connected Instagram and TikTok accounts.</li>
              <li>Track post performance and analytics.</li>
              <li>Manage multiple campaigns and social media accounts.</li>
              <li>Collaborate with brands on UGC (user-generated content) campaigns.</li>
            </ul>
            <p className="mt-2">
              The Service requires you to connect your social media accounts via OAuth. We act as an
              authorized agent posting content on your behalf using the official platform APIs.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">4. Account Responsibilities</h2>
            <ul className="list-disc pl-6 space-y-1">
              <li>You are responsible for all activity that occurs under your account.</li>
              <li>You must not share your account credentials with others.</li>
              <li>You must notify us immediately of any unauthorized use of your account.</li>
              <li>We reserve the right to suspend or terminate accounts that violate these Terms.</li>
              <li>You are responsible for maintaining valid connections to your social media accounts, including re-authenticating when tokens expire.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">5. User Content</h2>

            <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mt-4 mb-2">5.1 Ownership</h3>
            <p>
              You retain all ownership rights to the content you upload to the Service. By uploading content,
              you grant us a limited, non-exclusive license to store, process, and transmit your content
              solely for the purpose of providing the Service (e.g., storing your videos and publishing
              them to your connected accounts).
            </p>

            <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mt-4 mb-2">5.2 Content Restrictions</h3>
            <p>You agree not to upload, schedule, or publish content that:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>Infringes on any third party&apos;s intellectual property rights.</li>
              <li>Contains illegal, defamatory, harassing, threatening, or obscene material.</li>
              <li>Contains malware, viruses, or harmful code.</li>
              <li>Violates Instagram&apos;s or TikTok&apos;s community guidelines or terms of service.</li>
              <li>Promotes violence, discrimination, or illegal activities.</li>
              <li>Contains personally identifiable information of others without their consent.</li>
              <li>Is spam or deceptive in nature.</li>
            </ul>

            <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mt-4 mb-2">5.3 Content Removal</h3>
            <p>
              We reserve the right to remove any content that violates these Terms or applicable law,
              without prior notice. We are not obligated to monitor user content but may do so at our
              discretion.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">6. Third-Party Platform Compliance</h2>
            <ul className="list-disc pl-6 space-y-1">
              <li>You are solely responsible for complying with Instagram&apos;s and TikTok&apos;s terms of service, community guidelines, and content policies.</li>
              <li>RippleUGC uses official platform APIs (Instagram Graph API, TikTok Content Posting API) and is subject to their terms and rate limits.</li>
              <li>We are not responsible for changes to third-party APIs, policies, or services that may affect the functionality of the Service.</li>
              <li>If your social media accounts are suspended or banned by the platform, we cannot restore access or reverse the action.</li>
              <li>You acknowledge that posting frequency, content type, and engagement patterns may be subject to platform-specific limits.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">7. Subscription and Payment</h2>

            <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mt-4 mb-2">7.1 Pricing</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li>The Service offers free and paid subscription plans as described on our pricing page.</li>
              <li>Prices are subject to change with 30 days&apos; notice.</li>
              <li>All prices are in US dollars unless otherwise stated.</li>
            </ul>

            <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mt-4 mb-2">7.2 Billing</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li>Payments are processed securely through Stripe.</li>
              <li>Subscriptions are billed on a recurring basis (monthly or annually, depending on your plan).</li>
              <li>You authorize us to charge your payment method on each billing cycle.</li>
              <li>Failed payments may result in service interruption or downgrade.</li>
            </ul>

            <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mt-4 mb-2">7.3 Refunds and Cancellation</h3>
            <ul className="list-disc pl-6 space-y-1">
              <li>You may cancel your subscription at any time through your account settings or Stripe billing portal.</li>
              <li>Cancellation takes effect at the end of the current billing period.</li>
              <li>We do not provide pro-rated refunds for partial billing periods.</li>
              <li>Refund requests for exceptional circumstances may be submitted to support@rippleugc.com within 14 days of the charge.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">7.4 Creator Payouts</h2>
            <p>
              Creators can be paid through two different arrangements. Which one applies depends
              on how you fund the campaign, and they are not equivalent — please read both.
            </p>

            <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mt-4 mb-2">
              (a) Direct payouts from your own connected account
            </h3>
            <p>
              If you connect your own PayPal or Wise account and pay creators from it, funds move
              from your account to the creator&apos;s account using your credentials. RippleUGC
              initiates the request on your instruction and does not take possession of those
              funds.
            </p>

            <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mt-4 mb-2">
              (b) Prefunded balances (&quot;escrow&quot;)
            </h3>
            <p>
              If you add funds to a prefunded campaign balance, those funds are transferred to
              RippleUGC and are held in accounts controlled by RippleUGC until a payout is
              released. RippleUGC records your balance on a per-brand ledger, but the underlying
              funds are not held in a segregated or separately insured account for you, and they
              may be held together with funds belonging to other brands and to RippleUGC. When a
              payout is released, it is sent from a RippleUGC account to the creator.
            </p>
            <p className="mt-2">
              A prefunded balance is not a deposit, is not insured, and does not earn interest.
              You are an unsecured creditor of RippleUGC in respect of that balance.
            </p>

            <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mt-4 mb-2">
              Your responsibilities
            </h3>
            <ul className="list-disc pl-6 space-y-1">
              <li>Maintaining sufficient funds in your connected payout accounts, or a sufficient prefunded balance, to cover amounts you have agreed to pay.</li>
              <li>The accuracy of the payment amounts and recipients you approve.</li>
              <li>Compliance with the terms of service, and any anti-money-laundering (AML) or know-your-customer (KYC) requirements, of any payout provider you connect.</li>
              <li>Provider fees charged on payouts you initiate under (a).</li>
              <li>Your own tax obligations arising from amounts you pay to creators.</li>
            </ul>

            <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mt-4 mb-2">
              Tax information and reporting
            </h3>
            <p>
              Depending on the arrangement used and on your and the creator&apos;s location,
              RippleUGC, you, or a payment provider may be required to collect tax information
              (such as a Form W-9 or W-8BEN) and to file information returns. RippleUGC may
              require creators and brands to supply tax information before a payout is released,
              and may withhold a payout until it is supplied. Each party remains responsible for
              its own tax obligations. Nothing in these Terms is tax advice.
            </p>
            <p className="mt-2">
              By connecting a payout provider you agree to that provider&apos;s terms. Except as
              required by applicable law, RippleUGC is not liable for funds lost, delayed, or
              misdirected by a third-party payment provider.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">8. Intellectual Property</h2>
            <ul className="list-disc pl-6 space-y-1">
              <li>The Service, including its design, features, code, and branding, is owned by RippleUGC and protected by intellectual property laws.</li>
              <li>You may not copy, modify, distribute, sell, or lease any part of the Service.</li>
              <li>You may not reverse engineer or attempt to extract the source code of the Service.</li>
              <li>&quot;RippleUGC&quot; and associated logos are trademarks of RippleUGC. You may not use them without written permission.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">9. Prohibited Uses</h2>
            <p>You agree not to:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>Use the Service for any illegal purpose or in violation of any applicable law.</li>
              <li>Attempt to gain unauthorized access to the Service, other accounts, or computer systems.</li>
              <li>Use bots, scrapers, or automated tools to access the Service (except through our official API, if provided).</li>
              <li>Interfere with or disrupt the Service or its infrastructure.</li>
              <li>Circumvent any rate limiting, access controls, or security measures.</li>
              <li>Resell, sublicense, or provide the Service to third parties without authorization.</li>
              <li>Use the Service to send unsolicited communications or spam.</li>
              <li>Impersonate another person or entity.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">10. Service Availability</h2>
            <ul className="list-disc pl-6 space-y-1">
              <li>We strive to maintain high availability but do not guarantee uninterrupted access to the Service.</li>
              <li>The Service may be temporarily unavailable due to maintenance, updates, or circumstances beyond our control.</li>
              <li>We are not liable for any losses resulting from scheduled posts failing to publish due to service downtime, API changes, or platform outages.</li>
              <li>We will make reasonable efforts to notify you of planned maintenance in advance.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">11. Limitation of Liability</h2>
            <p>
              TO THE MAXIMUM EXTENT PERMITTED BY LAW, RIPPLEUGC AND ITS OFFICERS, DIRECTORS, EMPLOYEES,
              AND AGENTS SHALL NOT BE LIABLE FOR:
            </p>
            <ul className="list-disc pl-6 space-y-1">
              <li>Any indirect, incidental, special, consequential, or punitive damages.</li>
              <li>Any loss of profits, revenue, data, or business opportunities.</li>
              <li>Any damages arising from your use of or inability to use the Service.</li>
              <li>Any damages arising from content posted to your social media accounts through the Service.</li>
              <li>Any actions taken by Instagram, TikTok, or other third-party platforms.</li>
            </ul>
            <p className="mt-2">
              OUR TOTAL LIABILITY FOR ANY CLAIMS ARISING FROM OR RELATED TO THE SERVICE SHALL NOT EXCEED
              THE AMOUNT YOU PAID US IN THE TWELVE (12) MONTHS PRECEDING THE CLAIM.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">12. Disclaimer of Warranties</h2>
            <p>
              THE SERVICE IS PROVIDED &quot;AS IS&quot; AND &quot;AS AVAILABLE&quot; WITHOUT WARRANTIES OF
              ANY KIND, WHETHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO IMPLIED WARRANTIES OF
              MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND NON-INFRINGEMENT.
            </p>
            <p className="mt-2">We do not warrant that:</p>
            <ul className="list-disc pl-6 space-y-1">
              <li>The Service will meet your specific requirements.</li>
              <li>The Service will be uninterrupted, timely, secure, or error-free.</li>
              <li>Posts will be published successfully to all platforms at all times.</li>
              <li>Analytics data will be 100% accurate or real-time.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">13. Indemnification</h2>
            <p>
              You agree to indemnify, defend, and hold harmless RippleUGC and its officers, directors,
              employees, and agents from any claims, damages, losses, liabilities, and expenses (including
              reasonable attorney&apos;s fees) arising from:
            </p>
            <ul className="list-disc pl-6 space-y-1">
              <li>Your use of the Service.</li>
              <li>Your violation of these Terms.</li>
              <li>Your violation of any third party&apos;s rights, including intellectual property rights.</li>
              <li>Content you upload or publish through the Service.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">14. Termination</h2>
            <ul className="list-disc pl-6 space-y-1">
              <li>You may terminate your account at any time by contacting us or through account settings.</li>
              <li>We may suspend or terminate your account at any time for violation of these Terms, with or without notice.</li>
              <li>Upon termination, your right to use the Service immediately ceases.</li>
              <li>We will delete your data in accordance with our Privacy Policy.</li>
              <li>Sections 5.1, 8, 11, 12, 13, and 15 survive termination.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">15. Governing Law and Disputes</h2>
            <ul className="list-disc pl-6 space-y-1">
              <li>These Terms are governed by the laws of the State of Delaware, United States, without regard to conflict of law principles.</li>
              <li>Any disputes arising from these Terms or the Service shall be resolved through binding arbitration under the rules of the American Arbitration Association.</li>
              <li>You agree to resolve disputes on an individual basis and waive any right to participate in class action lawsuits or class-wide arbitration.</li>
              <li>Notwithstanding the above, either party may seek injunctive relief in any court of competent jurisdiction.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">16. General</h2>
            <ul className="list-disc pl-6 space-y-1">
              <li><strong>Entire Agreement:</strong> These Terms, together with our Privacy Policy, constitute the entire agreement between you and RippleUGC.</li>
              <li><strong>Severability:</strong> If any provision of these Terms is found unenforceable, the remaining provisions remain in effect.</li>
              <li><strong>Waiver:</strong> Our failure to enforce any provision does not constitute a waiver of that provision.</li>
              <li><strong>Assignment:</strong> You may not assign your rights under these Terms. We may assign our rights without restriction.</li>
              <li><strong>Force Majeure:</strong> We are not liable for failures or delays caused by circumstances beyond our reasonable control.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">17. Contact Us</h2>
            <p>If you have questions about these Terms, please contact us at:</p>
            <ul className="list-none pl-0 mt-2 space-y-1">
              <li><strong>Email:</strong> legal@rippleugc.com</li>
              <li><strong>Website:</strong> https://rippleugc.com</li>
            </ul>
          </section>

        </div>
      </main>
    </div>
  );
}
