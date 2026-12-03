import React, { useState } from 'react';
import { AlertCircle, Link as LinkIcon, Upload, X } from 'lucide-react';

/**
 * Import d'un certificat Entrupy (lien officiel ou PDF) pour une ligne de
 * commande : page Entrupy et demandes de livraison.
 */
export interface EntrupyImportModalProps {
  item: {
    product_name: string;
    /** Sous-titre (n° de commande…) ; facultatif. */
    order_number?: string | null;
    entrupy_status: string | null;
    entrupy_cert_url: string | null;
  };
  onClose: () => void;
  onImport: (certUrl: string, pdfPath: string | null) => Promise<{ success: boolean; error?: string }>;
  onUploadPdf: (file: File) => Promise<{ success: boolean; url?: string; path?: string; error?: string }>;
}

export const EntrupyImportModal: React.FC<EntrupyImportModalProps> = ({ item, onClose, onImport, onUploadPdf }) => {
  const [mode, setMode] = useState<'url' | 'file'>('url');
  const [url, setUrl] = useState(item.entrupy_cert_url || '');
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleConfirm = async () => {
    setError('');
    if (mode === 'url') {
      if (!url.trim()) {
        setError('Merci de renseigner une URL');
        return;
      }
      setSubmitting(true);
      const result = await onImport(url.trim(), null);
      setSubmitting(false);
      if (!result.success) {
        setError(result.error || 'Erreur lors de l\'import');
        return;
      }
      onClose();
      return;
    }

    if (!file) {
      setError('Merci de sélectionner un fichier PDF');
      return;
    }
    setSubmitting(true);
    const uploadResult = await onUploadPdf(file);
    if (!uploadResult.success || !uploadResult.url) {
      setSubmitting(false);
      setError(uploadResult.error || 'Erreur lors de l\'envoi du fichier');
      return;
    }
    const result = await onImport(uploadResult.url, uploadResult.path || null);
    setSubmitting(false);
    if (!result.success) {
      setError(result.error || 'Erreur lors de l\'import');
      return;
    }
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[60] overflow-y-auto">
      <div className="fixed inset-0 bg-black bg-opacity-40" onClick={() => !submitting && onClose()} />
      <div className="flex min-h-full items-center justify-center p-4">
        <div className="relative bg-white rounded-xl shadow-xl w-full max-w-md p-5" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between mb-1">
            <h3 className="text-base font-semibold text-gray-900">
              {item.entrupy_status === 'completed' ? 'Remplacer le certificat' : 'Importer le certificat'}
            </h3>
            <button onClick={onClose} className="p-1 text-gray-400 hover:text-gray-600 rounded-lg transition-colors">
              <X className="h-5 w-5" />
            </button>
          </div>
          <p className="text-sm text-gray-500">{item.product_name}{item.order_number ? ` — ${item.order_number}` : ''}</p>

          <div className="flex items-center gap-2 mt-4">
            <button
              type="button"
              onClick={() => setMode('url')}
              className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                mode === 'url' ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              <LinkIcon className="h-3.5 w-3.5" /> Lien Entrupy
            </button>
            <button
              type="button"
              onClick={() => setMode('file')}
              className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                mode === 'file' ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              <Upload className="h-3.5 w-3.5" /> PDF
            </button>
          </div>

          <div className="mt-4">
            {mode === 'url' ? (
              <div>
                <label htmlFor="entrupy-url" className="block text-sm font-medium text-gray-700 mb-1">
                  URL officielle du certificat
                </label>
                <input
                  id="entrupy-url"
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://certificate.entrupy.com/..."
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-gray-900 focus:border-transparent text-sm"
                />
              </div>
            ) : (
              <div>
                <label htmlFor="entrupy-file" className="block text-sm font-medium text-gray-700 mb-1">
                  Fichier PDF
                </label>
                <input
                  id="entrupy-file"
                  type="file"
                  accept="application/pdf"
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                  className="w-full text-sm text-gray-600 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-gray-100 file:text-sm file:font-medium hover:file:bg-gray-200"
                />
              </div>
            )}
          </div>

          {error && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-center space-x-2 mt-3">
              <AlertCircle className="h-4 w-4 text-red-600 flex-shrink-0" />
              <p className="text-sm text-red-700">{error}</p>
            </div>
          )}

          <div className="flex justify-end space-x-3 mt-5">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors text-sm disabled:opacity-50"
            >
              Annuler
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={submitting}
              className="px-4 py-2 bg-gray-900 text-white rounded-lg hover:bg-gray-800 transition-colors text-sm font-medium disabled:opacity-50"
            >
              {submitting ? 'Import...' : 'Confirmer'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

