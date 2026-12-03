import React, { useState } from 'react';
import { BadgeCheck, Upload } from 'lucide-react';
import { Badge } from '../../ui/Badge';
import { EntrupyImportModal } from './EntrupyImportModal';
import { importEntrupyCertificate, uploadEntrupyPdf } from '../../../hooks/useEntrupyCertificates';

interface EntrupyCertBadgeProps {
  itemId: string;
  productName: string;
  status?: string | null;
  certUrl?: string | null;
  /** Appelé après l'import, pour rafraîchir la demande. */
  onSaved: () => void;
}

/**
 * Badge du certificat Entrupy d'un article de demande de livraison :
 * « à faire » cliquable pour l'importer directement (lien Entrupy ou PDF),
 * « joint » ouvre le certificat.
 */
export const EntrupyCertBadge: React.FC<EntrupyCertBadgeProps> = ({ itemId, productName, status, certUrl, onSaved }) => {
  const [open, setOpen] = useState(false);
  const done = status === 'completed' && !!certUrl;
  return (
    <>
      {done ? (
        <a href={certUrl!} target="_blank" rel="noopener noreferrer" title="Ouvrir le certificat">
          <Badge variant="success">
            <BadgeCheck className="h-3 w-3 mr-1" /> Certificat Entrupy joint
          </Badge>
        </a>
      ) : (
        <button type="button" onClick={() => setOpen(true)} title="Importer le certificat (lien Entrupy ou PDF)">
          <Badge variant="danger">
            <BadgeCheck className="h-3 w-3 mr-1" /> Certificat Entrupy à faire avant envoi
            <span className="ml-1.5 inline-flex items-center gap-0.5 underline">
              <Upload className="h-3 w-3" /> Ajouter
            </span>
          </Badge>
        </button>
      )}
      {open && (
        <EntrupyImportModal
          item={{ product_name: productName, entrupy_status: status ?? null, entrupy_cert_url: certUrl ?? null }}
          onClose={() => setOpen(false)}
          onUploadPdf={(file) => uploadEntrupyPdf(itemId, file)}
          onImport={async (url, path) => {
            const result = await importEntrupyCertificate(itemId, url, path);
            if (result.success) onSaved();
            return result;
          }}
        />
      )}
    </>
  );
};
