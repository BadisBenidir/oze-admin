import React from 'react';
import { Terms } from '../pages/reseller/Terms';
import { PrivacyPolicy } from '../pages/reseller/PrivacyPolicy';
import { TermsEn } from './TermsEn';
import { PrivacyPolicyEn } from './PrivacyPolicyEn';
import { useLang, LangSwitch } from './i18n';

/** /cgv et /confidentialite sans compte (liens de la landing et de l'inscription), en FR ou EN. */
export const PublicLegalPage: React.FC<{ kind: 'terms' | 'privacy' }> = ({ kind }) => {
  const en = useLang() === 'en';
  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-4xl mx-auto flex items-center justify-between px-4 pt-6">
        <a href="/" className="text-sm text-gray-500 hover:text-gray-900">
          ← {en ? 'Back' : 'Retour'}
        </a>
        <LangSwitch />
      </div>
      {kind === 'terms' ? en ? <TermsEn /> : <Terms /> : en ? <PrivacyPolicyEn /> : <PrivacyPolicy />}
    </div>
  );
};

export default PublicLegalPage;
