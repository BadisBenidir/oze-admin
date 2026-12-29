import React, { useEffect, useState } from 'react';
import { Scale, FileText, User, Briefcase, Building2 } from 'lucide-react';
import { Card, CardContent } from '../ui/Card';
import {
  COMPANY_LEGAL_NAME,
  COMPANY_SHARE_CAPITAL,
  COMPANY_SIRET,
  COMPANY_RCS,
  COMPANY_JURISDICTION_CITY,
  COMPANY_ADDRESS,
  COMPANY_VAT_NUMBER,
  MEDIATOR_NAME,
  MEDIATOR_URL,
  CGV_VERSION,
} from '../../config/legal';
import { periodFor, plansFor } from './plans';

/**
 * Traduction anglaise des CGV (pages/reseller/Terms.tsx), pour les visiteurs
 * de la landing en anglais (/cgv). Informative : la version française fait
 * foi. Toute modification de Terms.tsx doit être reportée ici.
 */
const passPrice = (id: 'drops' | 'revendeur') => plansFor('en').find((p) => p.id === id)?.price || '';
const PERIOD = periodFor('en');

type TermsTab = 'common' | 'individual' | 'sole_proprietorship' | 'company';

const TABS: { id: TermsTab; label: string; icon: React.ElementType }[] = [
  { id: 'common', label: 'General terms', icon: FileText },
  { id: 'individual', label: 'Consumers (B2C)', icon: User },
  { id: 'sole_proprietorship', label: 'Sole traders (EI)', icon: Briefcase },
  { id: 'company', label: 'Companies (B2B)', icon: Building2 },
];

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="space-y-2">
    <h4 className="text-sm font-semibold text-gray-900">{title}</h4>
    <div className="text-sm text-gray-600 leading-relaxed space-y-2">{children}</div>
  </div>
);

export const TermsEn: React.FC = () => {
  const [tab, setTab] = useState<TermsTab>('common');

  useEffect(() => {
    window.scrollTo(0, 0);
    document.title = 'Terms and conditions of sale – OZË Paris';
  }, []);

  return (
    <div className="max-w-4xl mx-auto w-full px-4 py-8">
      <div className="flex items-center gap-2 mb-1">
        <Scale className="h-5 w-5 text-gray-400" />
        <h3 className="text-lg font-semibold text-gray-900">General Terms and Conditions of Sale and Use</h3>
      </div>
      <p className="text-xs text-gray-400 mb-3">Version of {CGV_VERSION} — applicable to the OZË Paris professional portal.</p>
      <p className="mb-6 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
        This English translation is provided for information only. In the event of any discrepancy, the French version
        (« Conditions Générales de Vente et d'Utilisation ») prevails.
      </p>

      <div className="flex flex-wrap gap-2 mb-6">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
              tab === id ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      <Card>
        <CardContent className="p-6 space-y-6">
          {tab === 'common' && (
            <>
              <Section title="1. Authenticity and pre-owned goods">
                <p>
                  Every luxury leather item offered for sale undergoes a rigorous authenticity check before being listed.
                  If there is any doubt about an item's authenticity after receipt, the customer has the remedy set out in
                  the section applicable to their status below.
                </p>
                <p>
                  As these are pre-owned items, their condition (grade, patina, natural signs of wear) is described as
                  accurately as possible and illustrated by contractual photographs. Wear consistent with the stated grade
                  does not constitute a lack of conformity.
                </p>
                <p>
                  {COMPANY_LEGAL_NAME} falls under the VAT franchise scheme (article 293 B of the French General Tax
                  Code): VAT is not charged on sales, in accordance with the legal mention "TVA non applicable, art. 293 B
                  du CGI" shown on invoices.
                </p>
              </Section>
              <Section title="2. Orders and prices">
                <p>
                  Any order placed on the portal, as well as any lot won in an online auction, constitutes firm acceptance
                  of the prices and of these terms applicable to the status declared by the customer. Prices are stated in
                  euros, inclusive of any applicable taxes.
                </p>
              </Section>
              <Section title="2a. Auctions">
                <p>
                  Any bid placed on the portal is binding on its author. The winning bidder must pay the price of each
                  item won within <strong>24 hours</strong> of the auction closing.
                </p>
                <p>
                  Failing payment within this period, a <strong>late payment penalty equal to 5% of the hammer price of
                  the item, per day of delay</strong> (any day started being due) and per item, is automatically applied
                  until full payment. It is added to the price of the item, paid together with it and shown on the
                  corresponding invoice.
                </p>
                <p>
                  In addition, while a won item remains unpaid beyond this period, the customer's access to purchases and
                  auctions may be suspended, and OZË Paris may cancel the sale and relist the item, without prejudice to
                  any damages.
                </p>
              </Section>
              <Section title="3. Payment terms">
                <p>
                  Payment is made by bank card (Stripe payment provider), from the B2B wallet balance, or a combination of
                  both. An order is only confirmed once payment has actually been received.
                </p>
                <p>
                  The B2B wallet balance can be used for any purchase on the portal. If the account is closed, any unused
                  balance is refunded to the customer on simple request to contact@ozeparis.com.
                </p>
              </Section>
              <Section title="4. Delivery">
                <p>
                  Delivery times and terms are specified when shipping is requested. The transfer of risk is set out
                  according to the customer's status in the applicable section below.
                </p>
              </Section>
              <Section title="5. Disputes">
                <p>
                  These terms are governed by French law. The competent court in the event of a dispute depends on the
                  customer's status, as set out in the applicable section below.
                </p>
              </Section>
              <Section title="6. B2B Club subscriptions">
                <p>
                  <strong>6.1 Purpose.</strong> Access to the portal can be purchased online as a subscription ("pass"):
                  the <strong>Drops Pass</strong> ({passPrice('drops')} {PERIOD}) gives access to the B2B catalogue and
                  drops, buying by the piece; the <strong>Reseller Pass</strong> ({passPrice('revendeur')} {PERIOD}) adds
                  private auction sessions and bespoke sourcing. The Boutiques Pass is offered on quotation. The detailed
                  content of each pass is shown on the sign-up page.
                </p>
                <p>
                  <strong>6.2 Price and payment.</strong> The price is payable monthly in advance by bank card (Stripe
                  payment provider), VAT not applicable (article 293 B of the French General Tax Code). The subscription
                  renews automatically every month on its anniversary date unless cancelled. An invoice is issued for each
                  payment and remains available in « Mon profil » → « Mon abonnement ».
                </p>
                <p>
                  <strong>6.3 Term and cancellation.</strong> The subscription has no minimum term and can be cancelled at
                  any time from « Mon profil ». Cancellation takes effect at the end of the monthly period already paid,
                  until which access is maintained; the current month is not refunded.
                </p>
                <p>
                  <strong>6.4 Changing pass.</strong> Upgrading from the Drops Pass to the Reseller Pass is immediate: the
                  price difference is charged pro rata to the days remaining in the current period. Downgrading from the
                  Reseller Pass to the Drops Pass takes effect on the next renewal date.
                </p>
                <p>
                  <strong>6.5 Payment default.</strong> As the subscription renews automatically unless cancelled from «
                  Mon profil » (article 6.3), a failed or rejected payment does not amount to cancellation: the payment
                  for the monthly period started remains due in full. New payment attempts are made and the customer is
                  informed by email. Failing settlement, access is suspended until full payment. If the payment remains
                  unpaid 15 days after its due date, OZË Paris may terminate the subscription automatically, the unpaid
                  amount remaining due. Restoring access, including by taking out a new pass, is subject to prior payment
                  of the sums due. The customer's orders, wallet balance and information are kept.
                </p>
                <p>
                  <strong>Late payment penalties.</strong> For professional customers (sole traders, companies), any
                  subscription payment unpaid on its due date is automatically increased, without any reminder being
                  necessary, by <strong>10% of its amount per week of delay started</strong>, from the day after the due
                  date until full payment, plus the fixed recovery fee of €40 (articles L441-10 and D441-5 of the French
                  Commercial Code). For consumer customers, any subscription payment unpaid on its due date gives rise to
                  fixed late fees of <strong>€10 per week of delay started, capped at €30 per unpaid payment</strong>, as
                  well as interest at the legal rate from the formal notice (article 1231-6 of the French Civil Code).
                  Bank charges for rejected payments may be passed on to the customer.
                </p>
                <p>
                  <strong>6.6 Right of withdrawal.</strong> Professional customers (sole traders, companies) have no right
                  of withdrawal on the subscription. Consumer customers have 14 days from subscription; by accepting these
                  terms, they request immediate access to the Club and, if they withdraw, pay the share of the pass
                  corresponding to the period elapsed (see the "Consumers" tab).
                </p>
                <p>
                  <strong>6.7 Unfounded claims.</strong> Where a customer returns an item claiming a lack of authenticity,
                  a defect not described in the listing or any other lack of conformity, and this ground proves
                  inaccurate after verification by OZË Paris (authentic item, defect mentioned in the description or
                  visible in the photographs, wear consistent with the stated grade), OZË Paris reserves the right not to
                  renew the customer's subscription at the end of the current monthly period. This measure sanctions the
                  inaccurate claim and not the exercise of a right of return or withdrawal: it never deprives a consumer
                  customer of the refund due under their right of withdrawal, as set out in the "Consumers" tab.
                </p>
                <p>
                  <strong>6.8 Price changes.</strong> Any change to the price of a pass is notified by email at least 30
                  days before it applies; the customer may cancel free of charge before that date.
                </p>
                <p>
                  <strong>6.9 Account use.</strong> The account is personal. Sharing or reselling access, distributing
                  restricted content or any fraud may lead to immediate suspension of access, without refund of the
                  current period.
                </p>
              </Section>
              <Section title="7. Liability">
                <p>
                  OZË Paris cannot be held liable for indirect damage (loss of revenue, loss of margin, loss of
                  opportunity) suffered by a professional customer. Its liability is in any event limited to the price of
                  the item concerned. This limitation does not apply to consumer customers.
                </p>
              </Section>
              <Section title="8. Force majeure">
                <p>
                  Neither party can be held liable for a failure resulting from force majeure within the meaning of
                  article 1218 of the French Civil Code.
                </p>
              </Section>
              <Section title="9. Intellectual property">
                <p>
                  The photographs, descriptions and content of the portal are the property of OZË Paris. Any reproduction
                  or distribution, in particular to resell the items on other platforms, is prohibited without prior
                  written authorisation.
                </p>
              </Section>
              <Section title="10. Personal data">
                <p>
                  The data collected is processed in accordance with our privacy policy, available{' '}
                  <a href="/confidentialite" className="font-medium underline hover:text-gray-900">here</a>.
                </p>
              </Section>
              <Section title="11. Contact">
                <p>OZË Paris – contact@ozeparis.com – 6 rue d'Armaille, 75017 Paris, France.</p>
              </Section>
            </>
          )}

          {tab === 'individual' && (
            <>
              <Section title="Right of withdrawal">
                <p>
                  In accordance with articles L221-18 et seq. of the French Consumer Code, a customer acting as a
                  consumer has <strong>14 calendar days</strong> from receipt of the parcel to exercise their right of
                  withdrawal, without having to give any reason.
                </p>
                <p>
                  Return costs are borne by the customer. The item must be returned in its exact original condition, not
                  used beyond the usual checks, with all its accessories and, where fitted, its security seal (tag)
                  intact and not removed. A removed or broken seal may lead to a reduction of the refund in proportion to
                  the loss of value observed.
                </p>
                <p>
                  The customer may exercise their right of withdrawal by sending contact@ozeparis.com an unambiguous
                  statement or the model form below. OZË Paris refunds all sums paid, including initial delivery costs
                  (excluding the extra cost of a more expensive delivery method chosen by the customer), within 14 days of
                  receiving the withdrawal decision. This refund may be deferred until the item is received or proof of
                  its dispatch is provided. The refund is made using the same payment method as for the order. The right
                  of withdrawal also applies to items won in an online auction on the portal.
                </p>
              </Section>
              <Section title="Withdrawal form">
                <div className="rounded-lg border border-gray-200 bg-gray-50 p-4 space-y-1.5">
                  <p>To OZE PARIS, SAS, 6 rue d'Armaille, 75017 Paris, France, contact@ozeparis.com:</p>
                  <p>
                    I/We (*) hereby give notice that I/We (*) withdraw from my/our (*) contract of sale of the following
                    goods (*)/for the provision of the following service (*):
                  </p>
                  <p>Ordered on (*)/received on (*):</p>
                  <p>Name of consumer(s):</p>
                  <p>Address of consumer(s):</p>
                  <p>Signature of consumer(s) (only if this form is notified on paper):</p>
                  <p>Date:</p>
                  <p className="text-xs">(*) Delete as appropriate.</p>
                </div>
              </Section>
              <Section title="Withdrawal from the B2B Club subscription">
                <p>
                  Consumer customers have <strong>14 calendar days</strong> from subscribing to a pass to withdraw,
                  without having to give any reason, by email to contact@ozeparis.com.
                </p>
                <p>
                  <strong>Immediate access.</strong> By accepting these terms when subscribing, the customer declares: "I
                  ask for immediate access to the Club, before the end of my 14-day withdrawal period. I acknowledge that
                  if I withdraw, I will have to pay the share of the pass corresponding to the period already elapsed."
                  (article L221-25 of the French Consumer Code).
                </p>
                <p>
                  In the event of withdrawal, access to the account is closed and the customer is refunded the amount
                  paid for the pass, less the share corresponding to the period elapsed until receipt of their decision
                  (calculated pro rata by day), within 14 days of that receipt.
                </p>
                <p>
                  A return based on a claim that proves inaccurate (authenticity, undescribed defect) may lead to the
                  subscription not being renewed at the end of the current period, under article 6.7 of the general
                  terms. The refund due for the withdrawal is still paid in full.
                </p>
              </Section>
              <Section title="Legal guarantees">
                <p>
                  Consumer customers benefit from the legal guarantee of conformity (articles L217-3 et seq. of the French
                  Consumer Code) and the legal guarantee against hidden defects (articles 1641 et seq. of the French Civil
                  Code).
                </p>
                <p>
                  For second-hand goods, any lack of conformity appearing within twelve months of delivery is presumed to
                  have existed at the time of delivery.
                </p>
                <div className="rounded-lg border border-gray-300 p-4 space-y-2">
                  <p className="font-semibold text-gray-900">Legal guarantee of conformity</p>
                  <p>
                    The consumer has two years from delivery of the goods to invoke the legal guarantee of conformity if a
                    lack of conformity appears. For second-hand goods, during the first twelve months following delivery,
                    the consumer only needs to establish the existence of the lack of conformity and not the date on which
                    it appeared.
                  </p>
                  <p>
                    Where the contract of sale provides for the continuous supply of digital content or a digital service
                    for more than two years, the legal guarantee applies to that digital content or service throughout
                    the planned supply period. During this period, the consumer only needs to establish the existence of
                    the lack of conformity affecting the digital content or service and not the date on which it appeared.
                  </p>
                  <p>
                    The legal guarantee of conformity obliges the professional, where applicable, to provide all updates
                    necessary to keep the goods in conformity.
                  </p>
                  <p>
                    The legal guarantee of conformity entitles the consumer to have the goods repaired or replaced within
                    thirty days of their request, free of charge and without major inconvenience to them.
                  </p>
                  <p>
                    If the goods are repaired under the legal guarantee of conformity, the consumer benefits from a
                    six-month extension of the initial guarantee.
                  </p>
                  <p>
                    If the consumer requests repair but the seller imposes replacement, the legal guarantee of conformity
                    is renewed for two years from the date of replacement.
                  </p>
                  <p>
                    The consumer may obtain a price reduction while keeping the goods, or terminate the contract and be
                    refunded in full upon returning the goods, if:
                    <br />
                    1° The professional refuses to repair or replace the goods;
                    <br />
                    2° The repair or replacement takes place after a period of thirty days;
                    <br />
                    3° The repair or replacement causes major inconvenience to the consumer, in particular where the
                    consumer permanently bears the costs of taking back or removing the non-conforming goods, or bears the
                    costs of installing the repaired or replacement goods;
                    <br />
                    4° The lack of conformity persists despite the seller's unsuccessful attempt to remedy it.
                  </p>
                  <p>
                    The consumer is also entitled to a price reduction or termination of the contract where the lack of
                    conformity is so serious that it justifies an immediate price reduction or termination. The consumer
                    is then not required to request repair or replacement first.
                  </p>
                  <p>The consumer is not entitled to terminate the sale if the lack of conformity is minor.</p>
                  <p>
                    Any period during which the goods are out of use for repair or replacement suspends the remaining
                    guarantee until the repaired goods are delivered.
                  </p>
                  <p>
                    The rights mentioned above result from articles L. 217-1 to L. 217-32 of the French Consumer Code.
                  </p>
                  <p>
                    A seller who in bad faith obstructs the legal guarantee of conformity is liable to a civil fine of up
                    to €300,000, which may be increased to 10% of average annual turnover (article L. 241-5 of the French
                    Consumer Code).
                  </p>
                  <p>
                    The consumer also benefits from the legal guarantee against hidden defects under articles 1641 to 1649
                    of the French Civil Code, for two years from discovery of the defect. This guarantee entitles the
                    consumer to a price reduction if the goods are kept, or a full refund upon return of the goods.
                  </p>
                </div>
              </Section>
              <Section title="Delivery and transfer of risk">
                <p>
                  Unless a different time is stated when ordering, the item is delivered no later than 30 days after the
                  order is confirmed. The risk of loss or damage passes when the customer, or a third party designated by
                  them, takes physical possession of the item (article L216-4 of the French Consumer Code).
                </p>
              </Section>
              <Section title="Cancelling the subscription">
                <p>
                  Consumer customers may cancel their subscription at any time, free of charge, from « Mon profil » → «
                  Mon abonnement », using the cancellation feature provided for in article L215-1-1 of the French Consumer
                  Code.
                </p>
              </Section>
              <Section title="Consumer mediation">
                <p>
                  In the event of a dispute not resolved directly with OZË Paris, consumer customers may use the consumer
                  mediation service free of charge: {MEDIATOR_NAME} ({MEDIATOR_URL}).
                </p>
              </Section>
              <Section title="Competent court">
                <p>
                  In the event of a dispute, consumer customers may bring proceedings, at their choice, before the court
                  of the place where they lived when the contract was concluded or when the harmful event occurred, or any
                  other court with territorial jurisdiction under the French Code of Civil Procedure (article R631-3 of
                  the French Consumer Code).
                </p>
              </Section>
            </>
          )}

          {(tab === 'sole_proprietorship' || tab === 'company') && (
            <>
              <Section title="No right of withdrawal">
                <p>
                  A customer who has declared the status {tab === 'company' ? 'Company' : 'Sole trader (EI)'} buys in a
                  professional capacity for the needs of their business (resale and stock building). In accordance with
                  article L221-3 of the French Consumer Code (a contrario), the right of withdrawal provided for consumers
                  does not apply: the order or winning bid is firm and final once validated.
                </p>
              </Section>
              <Section title="Receipt and claims">
                <p>
                  Any anomaly or lack of conformity of the item compared with the shipping note must be reported in
                  writing within a strict time limit of <strong>48 working hours</strong> after delivery. After this
                  period, the goods are deemed compliant and accepted without reservation.
                </p>
              </Section>
              <Section title="Authenticity guarantee">
                <p>
                  If, despite the checks carried out, an item turns out not to be authentic, the professional customer is
                  refunded the full price paid, under the guarantee of the AACD (Japanese association regulating the
                  pre-owned luxury trade). Any authenticity dispute must be notified in writing to contact@ozeparis.com
                  within 14 days of delivery, together with an authentication report from a recognised professional. The
                  item must be returned in the exact condition in which it was delivered, with its seal intact where
                  applicable.
                </p>
              </Section>
              <Section title="Transfer of risk">
                <p>
                  By way of derogation from article 1196 of the French Civil Code, the risk of loss or damage passes to the
                  customer as soon as the parcel is handed to the carrier.
                </p>
              </Section>
              <Section title="Late payment penalties">
                <p>
                  As payment is made when ordering, no payment period is granted. In the event of late payment or payment
                  incident, late payment penalties are automatically due at three times the legal interest rate, plus a
                  fixed recovery fee of €40.
                </p>
              </Section>
              <Section title="Invoicing">
                {tab === 'company' ? (
                  <p>
                    The customer undertakes to provide a valid SIRET number or, for a company established in another
                    European Union member state, its intra-community VAT number, required before any invoice is issued.
                    Invoices issued by OZE PARIS, SAS bear the mention "TVA non applicable, art. 293 B du CGI" (VAT not
                    applicable).
                  </p>
                ) : (
                  <p>
                    The customer undertakes to provide a valid SIRET number, required before any invoice is issued.
                    Invoices issued by OZE PARIS, SAS bear the mention "TVA non applicable, art. 293 B du CGI" (VAT not
                    applicable).
                  </p>
                )}
              </Section>
              <Section title="Competent court">
                <p>
                  Where the customer is a trader, any dispute arising from the performance or interpretation of these
                  terms falls under the exclusive jurisdiction of the courts of the place of OZË Paris's registered office
                  ({COMPANY_JURISDICTION_CITY}), including in the event of multiple defendants or third-party claims.
                </p>
              </Section>
            </>
          )}
        </CardContent>
      </Card>

      <p className="text-xs text-gray-400 mt-6">
        {COMPANY_LEGAL_NAME} with share capital of €{COMPANY_SHARE_CAPITAL} — SIRET {COMPANY_SIRET} — {COMPANY_RCS} — EU VAT {COMPANY_VAT_NUMBER} — {COMPANY_ADDRESS}
      </p>
    </div>
  );
};

export default TermsEn;
