import React, { useEffect } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Card, CardContent } from '../ui/Card';
import {
  COMPANY_LEGAL_NAME,
  COMPANY_SHARE_CAPITAL,
  COMPANY_RCS,
  COMPANY_ADDRESS,
  COMPANY_CONTACT_EMAIL,
  PRIVACY_VERSION,
} from '../../config/legal';

/**
 * Traduction anglaise de la politique de confidentialité
 * (pages/reseller/PrivacyPolicy.tsx), pour /confidentialite en anglais.
 * Toute modification de la version française doit être reportée ici.
 */
const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="space-y-2">
    <h4 className="text-sm font-semibold text-gray-900">{title}</h4>
    <div className="text-sm text-gray-600 leading-relaxed space-y-2">{children}</div>
  </div>
);

export const PrivacyPolicyEn: React.FC = () => {
  useEffect(() => {
    window.scrollTo(0, 0);
    document.title = 'Privacy policy – OZË Paris';
  }, []);

  return (
    <div className="max-w-4xl mx-auto w-full px-4 py-8">
      <div className="flex items-center gap-2 mb-1">
        <ShieldCheck className="h-5 w-5 text-gray-400" />
        <h3 className="text-lg font-semibold text-gray-900">Privacy policy</h3>
      </div>
      <p className="text-xs text-gray-400 mb-3">Version of {PRIVACY_VERSION}</p>
      <p className="mb-6 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
        This English translation is provided for information only. In the event of any discrepancy, the French version
        prevails.
      </p>

      <Card>
        <CardContent className="p-6 space-y-6">
          <Section title="1. Data controller">
            <p>
              {COMPANY_LEGAL_NAME} with share capital of €{COMPANY_SHARE_CAPITAL}, {COMPANY_RCS}, {COMPANY_ADDRESS}.
              Contact for any question about your data: {COMPANY_CONTACT_EMAIL}.
            </p>
          </Section>

          <Section title="2. Data collected">
            <ul className="list-disc pl-5 space-y-1">
              <li>Identification and contact data: last name, first name, email, phone, delivery and billing address.</li>
              <li>
                Business data: status (individual, sole trader, company), company name, SIRET number, intra-community VAT
                number.
              </li>
              <li>
                Account and usage data: login credentials, pass subscribed, order history, bids placed, B2B wallet
                balance, sourcing requests and exchanges with our team.
              </li>
              <li>Payment data: processed directly by our provider Stripe. OZË Paris never stores your card numbers.</li>
              <li>Technical data: IP address, connection logs, browser type.</li>
            </ul>
          </Section>

          <Section title="3. Purposes and legal bases">
            <ul className="list-disc pl-5 space-y-1">
              <li>
                Creating and managing the account, processing orders, auctions, subscriptions and deliveries: performance
                of the contract.
              </li>
              <li>Invoicing and accounting and tax obligations: legal obligation.</li>
              <li>Fraud prevention, portal security, handling returns and disputes: legitimate interest.</li>
              <li>
                Sending information about drops, auctions and new arrivals: legitimate interest for professional
                customers; consent for consumer customers. You can unsubscribe at any time via the link in each email.
              </li>
            </ul>
          </Section>

          <Section title="4. Recipients">
            <p>Your data is intended for the OZË Paris team and our processors, strictly within the scope of their tasks:</p>
            <ul className="list-disc pl-5 space-y-1">
              <li>Vercel: hosting of the portal and audience measurement of public pages (Vercel Web Analytics);</li>
              <li>
                Supabase: database, authentication and file storage, on servers located in the European Union (Frankfurt,
                Germany);
              </li>
              <li>Stripe: payment of orders and subscriptions;</li>
              <li>Resend: sending emails (confirmations, invoices, notifications);</li>
              <li>Sendcloud: creating shipping labels and tracking parcels;</li>
              <li>Qonto: issuing invoices;</li>
              <li>Google (Google Maps Platform): assisted address entry;</li>
            </ul>
            <p>as well as the carriers in charge of deliveries. It is never sold or rented to third parties.</p>
          </Section>

          <Section title="5. Transfers outside the European Union">
            <p>
              Some providers (Stripe, Vercel, Resend and Google) may process data in the United States. These transfers
              are governed by the EU–US Data Privacy Framework and/or the European Commission's standard contractual
              clauses.
            </p>
          </Section>

          <Section title="6. Retention periods">
            <ul className="list-disc pl-5 space-y-1">
              <li>Account data: for the lifetime of the account, then 3 years after the last contact for marketing purposes.</li>
              <li>Invoices and accounting records: 10 years (article L123-22 of the French Commercial Code).</li>
              <li>Data related to a dispute: until the end of the proceedings and expiry of appeal periods.</li>
              <li>Connection logs: 12 months.</li>
            </ul>
          </Section>

          <Section title="7. Your rights">
            <p>
              Under the GDPR and the French Data Protection Act, you have the right to access, rectify, erase, restrict,
              object to and port your data, as well as the right to set instructions regarding its fate after your death.
              To exercise these rights: {COMPANY_CONTACT_EMAIL}. You will receive a reply within one month. You may also
              lodge a complaint with the CNIL (www.cnil.fr), the French data protection authority.
            </p>
          </Section>

          <Section title="8. Cookies">
            <p>
              The portal only uses cookies and storage technologies that are strictly necessary for it to work
              (authentication, keeping you logged in, remembering your language). They do not require your consent.
            </p>
            <p>
              The public pages (home and sign-up) also use Vercel Web Analytics audience measurement, which sets no
              cookies and only produces aggregated traffic statistics.
            </p>
          </Section>

          <Section title="9. Security">
            <p>
              OZË Paris implements appropriate technical and organisational measures to protect your data: encrypted
              connections (HTTPS), access restricted to authorised persons only, access control to databases.
            </p>
          </Section>

          <Section title="10. Changes">
            <p>This policy may be updated. The date of the latest version is shown at the top of the page.</p>
          </Section>
        </CardContent>
      </Card>
    </div>
  );
};

export default PrivacyPolicyEn;
