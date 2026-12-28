import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader } from '../ui/Card';
import { Badge } from '../ui/Badge';
import { Product } from '../../hooks/useProducts';
import { useAdminAuth } from '../../hooks/useAdminAuth';
import { ProductLabel } from '../products/ProductLabel';
import { BarcodeScanner } from '../products/BarcodeScanner';
import { Modal } from '../ui/Modal';
import { validateProductByBarcode } from '../../services/productValidationService';
import { DirectB2BSaleModal } from '../products/DirectB2BSaleModal';
import { ProductSaleDetails } from '../products/ProductSaleDetails';
import { ProductSourcingOwner } from '../products/ProductSourcingOwner';
import { ImageLightbox } from '../ui/ImageLightbox';
import {
  ArrowLeft,
  Package,
  Calendar,
  Tag,
  Palette,
  Weight,
  Eye,
  Edit,
  Trash2,
  ChevronLeft,
  ChevronRight,
  ScanLine,
  AlertTriangle,
  ZoomIn,
  Handshake,
  Image as ImageIcon,
  Download,
  PackageCheck
} from 'lucide-react';
import { ProductPosterModal } from '../products/ProductPosterModal';
import { downloadProductPhotos } from '../../utils/downloadProductPhotos';
import { useHideFigures } from '../../hooks/useHideFigures';
import { CreateProduct } from './CreateProduct';

interface ProductDetailProps {
  productId: string;
  onBack: () => void;
  onEdit?: (productId: string) => void;
  onProductUpdate?: () => void; // Callback pour actualiser la liste
  backLabel?: string; // Libellé du bouton retour (ex. « Retour aux sacs » depuis l'association Whatnot)
}

export const ProductDetail: React.FC<ProductDetailProps> = ({ productId, onBack, onEdit, onProductUpdate, backLabel }) => {
  const { show: showFigure } = useHideFigures();
  const { isAdmin } = useAdminAuth();
  const [product, setProduct] = useState<Product | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentImageIndex, setCurrentImageIndex] = useState(0);
  const [zoomedDefectIndex, setZoomedDefectIndex] = useState<number | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [showDirectSaleModal, setShowDirectSaleModal] = useState(false);
  const [statusUpdateSuccess, setStatusUpdateSuccess] = useState(false);
  const [showPoster, setShowPoster] = useState(false);
  // Modification sur place quand la fiche est ouverte depuis une enchère, un drop… (pas de onEdit fourni).
  const [editingInline, setEditingInline] = useState(false);
  // Téléchargement de toutes les photos en ZIP : progression « 3/16 » pendant la préparation.
  const [photosProgress, setPhotosProgress] = useState<string | null>(null);
  const handleDownloadPhotos = async () => {
    if (!product) return;
    setPhotosProgress('0/…');
    try {
      const result = await downloadProductPhotos({
        images: product.images,
        defectImages: product.defect_images || [],
        baseName: product.reference || product.product_code || product.name,
        onProgress: (done, total) => setPhotosProgress(`${done}/${total}`),
      });
      if (result.downloaded === 0) alert("Aucune photo n'a pu être téléchargée.");
      else if (result.failed > 0) alert(`${result.failed} photo(s) n'ont pas pu être téléchargées ; les autres sont dans le fichier.`);
    } finally {
      setPhotosProgress(null);
    }
  };

  // Validation par scan (mise en ligne après lecture du code-barres)
  const [showScanModal, setShowScanModal] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const handleScanValidate = async (code: string) => {
    if (!product) return;
    // Le code scanné doit correspondre à l'article affiché.
    if (product.barcode && code.trim().toUpperCase() !== product.barcode.toUpperCase()) {
      setScanError(`Ce code (${code}) ne correspond pas à cet article (${product.barcode}).`);
      return;
    }
    const outcome = await validateProductByBarcode(code);
    if (outcome.status === 'validated' || outcome.status === 'already-online') {
      setProduct({ ...product, status: 'for-sale-online' });
      setShowScanModal(false);
      setScanError(null);
      onProductUpdate?.();
    } else if (outcome.status === 'no-photos') {
      setScanError('Ajoute au moins une photo à cet article avant de le mettre en ligne.');
    } else if (outcome.status === 'no-price') {
      setScanError('Renseigne un prix de vente avant de mettre cet article en ligne.');
    } else if (outcome.status === 'reserved-sourcing') {
      setScanError('Cet article est réservé à un sourcing sur mesure — pas de mise en ligne.');
    } else if (outcome.status === 'not-found') {
      setScanError('Référence inconnue en base.');
    } else if (outcome.status === 'error') {
      setScanError(outcome.message);
    }
  };

  const fetchProduct = async () => {
    if (!isAdmin) return;

    try {
      setLoading(true);
      setError(null);

      const { supabase } = await import('../../lib/supabase');

      const { data, error: fetchError } = await supabase
        .from('products')
        .select(`
          *,
          brand:brands(id, name),
          category:categories(id, name)
        `)
        .eq('id', productId)
        .single();

      if (fetchError) {
        throw new Error(fetchError.message);
      }

      setProduct(data);

    } catch (err) {
      console.error('Erreur lors du chargement du produit:', err);
      setError(err instanceof Error ? err.message : 'Erreur inconnue');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchProduct();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productId, isAdmin]);

  const nextImage = () => {
    if (product && product.images.length > 1) {
      setCurrentImageIndex((prev) => 
        prev === product.images.length - 1 ? 0 : prev + 1
      );
    }
  };

  const previousImage = () => {
    if (product && product.images.length > 1) {
      setCurrentImageIndex((prev) => 
        prev === 0 ? product.images.length - 1 : prev - 1
      );
    }
  };

  // Reçu à l'atelier avant la vente (0240) : à la vente B2B, l'article est directement prêt à être livré.
  const [receivedBusy, setReceivedBusy] = useState(false);
  const handleToggleReceived = async (received: boolean) => {
    if (!product || receivedBusy) return;
    setReceivedBusy(true);
    try {
      const { supabase } = await import('../../lib/supabase');
      const { error: rpcError } = await supabase.rpc('admin_set_product_received', { p_product_id: product.id, p_received: received });
      if (rpcError) throw new Error(rpcError.message);
      await fetchProduct();
      onProductUpdate?.();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Erreur inconnue');
    } finally {
      setReceivedBusy(false);
    }
  };

  const handleStatusChange = async (newStatus: string) => {
    if (!product || !isAdmin || updatingStatus) return;
    
    try {
      setUpdatingStatus(true);
      
      const { supabase } = await import('../../lib/supabase');
      
      const { error } = await supabase
        .from('products')
        .update({ status: newStatus })
        .eq('id', productId);

      if (error) {
        throw new Error(error.message);
      }

      // Mettre à jour l'état local
      setProduct(prev => prev ? { ...prev, status: newStatus as any } : null);
      
      // Afficher le message de succès
      setStatusUpdateSuccess(true);
      setTimeout(() => setStatusUpdateSuccess(false), 2000);
      
      // Actualiser la liste des produits après un petit délai
      if (onProductUpdate) {
        setTimeout(() => onProductUpdate(), 500);
      }
      
    } catch (error) {
      console.error('Erreur lors de la mise à jour du statut:', error);
      alert('Erreur lors de la mise à jour du statut');
    } finally {
      setUpdatingStatus(false);
    }
  };

  const formatCondition = (condition: string) => {
    switch (condition) {
      case 'neuf': return 'Neuf';
      case 'excellent': return 'Excellent';
      case 'very-good': return 'Très bon';
      case 'good': return 'Bon';
      case 'fair': return 'Correct';
      case 'S': case 'A': case 'AB': case 'B': case 'BC': case 'C': case 'D':
        return `Grade ${condition}`;
      default: return condition;
    }
  };

  const formatStatus = (status: string) => {
    switch (status) {
      case 'draft': return 'Brouillon';
      case 'draft-b2b': return 'Brouillon (B2B)';
      case 'sourced-b2b': return '🎯 Sourcing sur mesure';
      case 'drop-b2b': return 'Drop B2B';
      case 'auction-b2b': return 'Enchère';
      case 'archived': return 'Archivé';
      case 'for-sale-online': return 'À vendre en ligne';
      case 'for-sale-other-platform': return 'À vendre sur autre plateforme';
      case 'for-sale-b2b': return 'Revendeurs B2B uniquement';
      case 'instant-b2b': return 'Achat immédiat B2B';
      case 'archived-instant-b2b': return 'Archivé achat immédiat';
      case 'reserved-b2b': return 'Réservé (B2B)';
      case 'sold-b2b': return 'Vendu (B2B)';
      case 'sold-online': return 'Vendu en ligne';
      case 'sold-other-platform': return 'Vendu sur autre plateforme';
      case 'sold-display': return 'Vendu - Affiché';
      case 'cadeau': return '🎁 Cadeau fidélité (en attente)';
      case 'cadeau-attribue': return '🎁 Cadeau attribué';
      case 'cadeau-livre': return '🎁 Cadeau livré';
      default: return status;
    }
  };

  const formatGenre = (genre: string) => {
    switch (genre) {
      case 'femme': return 'Femme';
      case 'homme': return 'Homme';
      case 'fille': return 'Fille';
      case 'garcon': return 'Garçon';
      default: return genre;
    }
  };

  if (editingInline) {
    return (
      <CreateProduct
        productId={productId}
        onBack={() => {
          setEditingInline(false);
          fetchProduct();
          onProductUpdate?.();
        }}
      />
    );
  }

  if (loading) {
    return (
      <div className="p-6 max-w-6xl mx-auto">
        <div className="animate-pulse">
          <div className="h-8 w-48 bg-gray-200 rounded mb-8"></div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            <div className="h-96 bg-gray-200 rounded-lg"></div>
            <div className="space-y-4">
              <div className="h-8 w-3/4 bg-gray-200 rounded"></div>
              <div className="h-6 w-1/2 bg-gray-200 rounded"></div>
              <div className="h-32 bg-gray-200 rounded"></div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (error || !product) {
    return (
      <div className="p-6 max-w-6xl mx-auto">
        <button
          onClick={onBack}
          className="flex items-center text-gray-600 hover:text-gray-800 mb-4"
        >
          <ArrowLeft className="h-4 w-4 mr-2" />
          {backLabel ?? 'Retour à la liste'}
        </button>
        <div className="text-center py-12">
          <Package className="h-12 w-12 text-gray-400 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-gray-900 mb-2">Produit non trouvé</h3>
          <p className="text-gray-500">{error || 'Ce produit n\'existe pas ou n\'est plus disponible.'}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 max-w-6xl mx-auto">
      {/* En-tête */}
      <div className="mb-8">
        <button
          onClick={onBack}
          className="flex items-center text-gray-600 hover:text-gray-800 mb-4 transition-colors touch-manipulation min-h-[44px]"
        >
          <ArrowLeft className="h-4 w-4 mr-2" />
          <span className="text-sm md:text-base">{backLabel ?? 'Retour à la liste des produits'}</span>
        </button>
        
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between space-y-4 lg:space-y-0">
          <div className="flex-1">
            <div className="flex flex-wrap items-start gap-x-3 gap-y-2 mb-2">
              <h1 className="text-xl md:text-2xl font-bold text-gray-900 min-w-0">{product.name}</h1>
              <span className="shrink-0 mt-1 md:mt-1.5">
              <Badge variant={
                product.status === 'for-sale-online' || product.status === 'for-sale-b2b' || product.status === 'instant-b2b' || product.status === 'cadeau-livre' ? 'success' :
                product.status === 'sold-online' || product.status === 'sold-other-platform' || product.status === 'sold-b2b' ? 'warning' :
                product.status === 'sold-display' || product.status === 'reserved-b2b' || product.status === 'cadeau-attribue' ? 'info' :
                product.status === 'sourced-b2b' || product.status === 'drop-b2b' || product.status === 'auction-b2b' ? 'purple' :
                product.status === 'draft' || product.status === 'draft-b2b' || product.status === 'cadeau' ? 'default' : 'info'
              }>
                {formatStatus(product.status)}
              </Badge>
              </span>
            </div>
            <p className="text-gray-600">{product.brand?.name || 'Sans marque'} • {product.product_code}</p>
            {product.b2b_reference && (
              <p className="text-sm text-gray-500 font-mono mt-1">SKU B2B : {product.b2b_reference}</p>
            )}
            <ProductSourcingOwner productId={productId} />
          </div>
          
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 lg:flex-shrink-0">
            {product.status === 'draft' && (
              <button
                onClick={() => { setScanError(null); setShowScanModal(true); }}
                className="flex items-center justify-center px-4 py-3 md:py-2 text-white bg-green-600 rounded-lg hover:bg-green-700 transition-colors touch-manipulation text-sm"
              >
                <ScanLine className="h-4 w-4 mr-2" />
                Valider par scan
              </button>
            )}
            <button
              onClick={() => setShowPoster(true)}
              className="flex items-center justify-center px-4 py-3 md:py-2 text-white bg-gray-900 rounded-lg hover:bg-gray-800 transition-colors touch-manipulation text-sm"
            >
              <ImageIcon className="h-4 w-4 mr-2" />
              Créer une affiche
            </button>
            {(product.images.length > 0 || (product.defect_images?.length ?? 0) > 0) && (
              <button
                onClick={handleDownloadPhotos}
                disabled={photosProgress !== null}
                title="Toutes les photos de l'article (et des défauts) dans un fichier ZIP"
                className="flex items-center justify-center px-4 py-3 md:py-2 text-gray-700 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors touch-manipulation text-sm disabled:opacity-60"
              >
                <Download className="h-4 w-4 mr-2" />
                {photosProgress ? `Préparation ${photosProgress}…` : 'Télécharger les photos'}
              </button>
            )}
            {(
              <button
                onClick={() => (onEdit ? onEdit(productId) : setEditingInline(true))}
                className="flex items-center justify-center px-4 py-3 md:py-2 text-gray-600 bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors touch-manipulation text-sm"
              >
                <Edit className="h-4 w-4 mr-2" />
                Modifier
              </button>
            )}
            <button className="flex items-center justify-center px-4 py-3 md:py-2 text-red-600 bg-red-50 rounded-lg hover:bg-red-100 transition-colors touch-manipulation text-sm">
              <Trash2 className="h-4 w-4 mr-2" />
              Supprimer
            </button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-8">
        {/* Galerie d'images */}
        <div className="space-y-4">
          <Card>
            <CardContent className="p-4">
              {product.images.length > 0 ? (
                <div className="space-y-4">
                  {/* Image principale */}
                  <div className="relative aspect-square bg-gray-50 rounded-lg overflow-hidden">
                    <img
                      src={product.images[currentImageIndex]}
                      alt={product.name}
                      onClick={() => setLightboxOpen(true)}
                      className="w-full h-full object-cover cursor-zoom-in"
                    />
                    
                    {product.images.length > 1 && (
                      <>
                        <button
                          onClick={previousImage}
                          className="absolute left-2 top-1/2 transform -translate-y-1/2 bg-black bg-opacity-50 text-white p-3 md:p-2 rounded-full hover:bg-opacity-75 touch-manipulation"
                        >
                          <ChevronLeft className="h-5 w-5 md:h-4 md:w-4" />
                        </button>
                        <button
                          onClick={nextImage}
                          className="absolute right-2 top-1/2 transform -translate-y-1/2 bg-black bg-opacity-50 text-white p-3 md:p-2 rounded-full hover:bg-opacity-75 touch-manipulation"
                        >
                          <ChevronRight className="h-5 w-5 md:h-4 md:w-4" />
                        </button>
                      </>
                    )}
                    
                    {product.images.length > 1 && (
                      <div className="absolute bottom-2 right-2 bg-black bg-opacity-50 text-white px-2 py-1 rounded text-xs">
                        {currentImageIndex + 1} / {product.images.length}
                      </div>
                    )}
                  </div>
                  
                  {/* Miniatures */}
                  {product.images.length > 1 && (
                    <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                      {product.images.map((image, index) => (
                        <button
                          key={index}
                          onClick={() => setCurrentImageIndex(index)}
                          className={`aspect-square rounded-lg overflow-hidden border-2 transition-all ${
                            index === currentImageIndex 
                              ? 'border-blue-500 ring-2 ring-blue-200' 
                              : 'border-gray-200 hover:border-gray-300'
                          }`}
                        >
                          <img
                            src={image}
                            alt={`${product.name} ${index + 1}`}
                            className="w-full h-full object-cover"
                          />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="aspect-square bg-gray-50 rounded-lg flex items-center justify-center">
                  <div className="text-center">
                    <Package className="h-12 w-12 text-gray-400 mx-auto mb-2" />
                    <p className="text-gray-500">Aucune image</p>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Informations du produit */}
        <div className="space-y-4 md:space-y-6">
          {/* Informations principales */}
          <Card>
            <CardHeader>
              <h2 className="text-xl font-semibold">Informations générales</h2>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium text-gray-500">Catégorie</label>
                  <p className="text-gray-900">{product.category?.name || 'Sans catégorie'}</p>
                </div>
                <div>
                  <label className="text-sm font-medium text-gray-500">Genre</label>
                  <p className="text-gray-900">{product.genre ? formatGenre(product.genre) : '—'}</p>
                </div>
                <div>
                  <label className="text-sm font-medium text-gray-500">Prix d'achat</label>
                  <p className="text-gray-900">
                    {product.purchase_price ? `${showFigure(product.purchase_price.toFixed(2))} €` : 'Non renseigné'}
                  </p>
                </div>
                <div>
                  <label className="text-sm font-medium text-gray-500">Prix de vente</label>
                  <p className="text-lg font-semibold text-gray-900">{product.sale_price.toFixed(2)} €</p>
                </div>
                {product.source_reference && (
                  <div>
                    <label className="text-sm font-medium text-gray-500">Référence fournisseur</label>
                    <p className="text-gray-900 font-mono text-sm">
                      {product.source_reference}
                      {product.source_platform && <span className="ml-2 font-sans text-gray-500">({product.source_platform})</span>}
                    </p>
                  </div>
                )}
                {(product as Product & { inbound_parcel?: string | null }).inbound_parcel && (
                  <div>
                    <label className="text-sm font-medium text-gray-500">Colis fournisseur</label>
                    <p className="mt-0.5">
                      <span className="inline-block rounded-md bg-indigo-50 px-2 py-0.5 text-sm font-medium text-indigo-700 ring-1 ring-indigo-200">
                        {(product as Product & { inbound_parcel?: string | null }).inbound_parcel}
                      </span>
                    </p>
                  </div>
                )}
              </div>
              
              {product.weight && (
                <div className="flex items-center space-x-2">
                  <Weight className="h-4 w-4 text-gray-400" />
                  <span className="text-sm text-gray-600">{product.weight}g</span>
                </div>
              )}
            </CardContent>
          </Card>

          <ProductSaleDetails
            productId={productId}
            reservedByOrderId={product.reserved_by_order_id}
            productReceivedAt={(product as Product & { received_at?: string | null }).received_at}
            inboundParcel={(product as Product & { inbound_parcel?: string | null }).inbound_parcel}
          />

          {/* État et statut */}
          <Card>
            <CardHeader>
              <h2 className="text-xl font-semibold">État du produit</h2>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium text-gray-500">Condition</label>
                  <div className="mt-1">
                    <Badge variant={
                      product.condition === 'neuf' || product.condition === 'excellent' ? 'success' : 
                      product.condition === 'very-good' ? 'info' : 'default'
                    }>
                      {formatCondition(product.condition)}
                    </Badge>
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium text-gray-500">Statut</label>
                  <div className="mt-1">
                    <select
                      value={product.status}
                      onChange={(e) => handleStatusChange(e.target.value)}
                      disabled={updatingStatus}
                      className={`w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm ${
                        updatingStatus ? 'opacity-50 cursor-not-allowed' : ''
                      }`}
                    >
                      {!['draft', 'draft-b2b', 'for-sale-online', 'for-sale-other-platform', 'for-sale-b2b', 'instant-b2b', 'archived-instant-b2b', 'for-auction-live', 'cadeau', 'sold-online', 'sold-b2b', 'sold-other-platform', 'sold-display'].includes(product.status) && (
                        // Statut géré ailleurs (enchère, drop, réservé…) : affiché tel quel au lieu de « Brouillon ».
                        <option value={product.status} disabled>{formatStatus(product.status)}</option>
                      )}
                      <optgroup label="📝 En préparation">
                        <option value="draft">Brouillon</option>
                        <option value="draft-b2b">Brouillon (B2B)</option>
                      </optgroup>
                      <optgroup label="🏪 Disponible à la vente">
                        <option value="for-sale-online">À vendre en ligne</option>
                        <option value="for-sale-other-platform">À vendre sur autre plateforme</option>
                        <option value="for-sale-b2b">Revendeurs B2B uniquement</option>
                        <option value="instant-b2b">Achat immédiat B2B</option>
                        <option value="for-auction-live">À vendre en live enchères</option>
                      </optgroup>
                      <optgroup label="🗄️ Archives">
                        <option value="archived-instant-b2b">Archivé achat immédiat</option>
                      </optgroup>
                      <optgroup label="🎁 Programme fidélité B2B">
                        <option value="cadeau">Cadeau fidélité (en attente d'attribution)</option>
                      </optgroup>
                      <optgroup label="✅ Vendu">
                        <option value="sold-online">Vendu en ligne</option>
                        <option value="sold-b2b">Vendu (B2B)</option>
                        <option value="sold-other-platform">Vendu sur autre plateforme</option>
                        <option value="sold-display">Vendu - Affiché sur le site</option>
                      </optgroup>
                    </select>
                    {updatingStatus && (
                      <p className="text-xs text-gray-500 mt-1">Mise à jour en cours...</p>
                    )}
                    {statusUpdateSuccess && (
                      <p className="text-xs text-green-600 mt-1">✓ Statut mis à jour avec succès</p>
                    )}
                    {(() => {
                      // Toujours visible : l'article est-il physiquement dans nos locaux ?
                      const receivedAt = (product as Product & { received_at?: string | null }).received_at;
                      return (
                        <label
                          title="Coché : les revendeurs voient le badge « Disponible à la livraison » (B2B, achat immédiat, enchères) et, une fois vendu, l'article est directement prêt à être livré"
                          className={`mt-2 flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm ${
                            receivedAt ? 'border-green-200 bg-green-50' : 'border-gray-200 bg-gray-50'
                          } ${receivedBusy ? 'opacity-50' : ''}`}
                        >
                          <input
                            type="checkbox"
                            checked={!!receivedAt}
                            disabled={receivedBusy}
                            onChange={(e) => handleToggleReceived(e.target.checked)}
                            className="mt-0.5 h-4 w-4 rounded border-gray-300 text-green-600"
                          />
                          <span>
                            <span className={`flex items-center gap-1 font-medium ${receivedAt ? 'text-green-800' : 'text-gray-800'}`}>
                              <PackageCheck className="h-3.5 w-3.5" />
                              {receivedBusy
                                ? 'Enregistrement…'
                                : receivedAt
                                  ? `Reçu dans nos locaux le ${new Date(receivedAt).toLocaleDateString('fr-FR')}`
                                  : 'Pas encore reçu dans nos locaux'}
                            </span>
                            <span className="block text-xs text-gray-500">
                              {receivedAt
                                ? 'Disponible à la livraison : badge visible des revendeurs, livraison demandable dès l\'achat.'
                                : 'Cochez quand l\'article est chez nous : badge « Disponible à la livraison » côté revendeurs.'}
                            </span>
                          </span>
                        </label>
                      );
                    })()}
                    {(product.status === 'draft' || product.status === 'draft-b2b') && (
                      <button
                        onClick={() => setShowDirectSaleModal(true)}
                        className="mt-2 flex items-center gap-1.5 text-xs font-medium text-gray-700 hover:text-gray-900"
                      >
                        <Handshake className="h-3.5 w-3.5" />
                        Vendu B2B (vente directe)
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {product.material && (
                <div>
                  <label className="text-sm font-medium text-gray-500">Matière</label>
                  <p className="text-gray-900 capitalize">{product.material}</p>
                </div>
              )}

              {product.colors && product.colors.length > 0 && (
                <div>
                  <label className="text-sm font-medium text-gray-500 flex items-center">
                    <Palette className="h-4 w-4 mr-1" />
                    Couleurs
                  </label>
                  <div className="flex flex-wrap gap-2 mt-2">
                    {product.colors.map((color, index) => (
                      <span
                        key={index}
                        className="inline-flex items-center px-3 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-800"
                      >
                        {color}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {product.description && (
                <div>
                  <label className="text-sm font-medium text-gray-500">Description</label>
                  <p className="text-gray-900 mt-1 whitespace-pre-line">{product.description}</p>
                </div>
              )}

              {product.defects && (
                <div>
                  <label className="text-sm font-medium text-gray-500">Défauts visibles</label>
                  <p className="text-gray-900 mt-1 whitespace-pre-line">{product.defects}</p>
                </div>
              )}

              {product.defect_images && product.defect_images.length > 0 && (
                <div>
                  <label className="text-sm font-medium text-gray-500 flex items-center">
                    <AlertTriangle className="h-4 w-4 mr-1" />
                    Photos des défauts ({product.defect_images.length})
                  </label>
                  <div className="flex flex-wrap gap-2 mt-2">
                    {product.defect_images.map((img, index) => (
                      <button
                        key={index}
                        type="button"
                        onClick={() => setZoomedDefectIndex(index)}
                        className="relative h-20 w-20 rounded-md overflow-hidden border border-red-200 group"
                      >
                        <img src={img} alt={`Défaut ${index + 1}`} className="w-full h-full object-cover" />
                        <span className="absolute inset-0 bg-black/0 group-hover:bg-black/30 flex items-center justify-center transition-colors">
                          <ZoomIn className="h-4 w-4 text-white opacity-0 group-hover:opacity-100" />
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Informations complémentaires */}
          <Card>
            <CardHeader>
              <h2 className="text-xl font-semibold">Informations complémentaires</h2>
            </CardHeader>
            <CardContent className="space-y-4">
              {product.serial_number && (
                <div>
                  <label className="text-sm font-medium text-gray-500 flex items-center">
                    <Tag className="h-4 w-4 mr-1" />
                    Numéro de série
                  </label>
                  <p className="font-mono text-gray-900">{product.serial_number}</p>
                </div>
              )}

              {product.internal_comments && (
                <div>
                  <label className="text-sm font-medium text-gray-500">Commentaires internes</label>
                  <p className="text-gray-900 mt-1">{product.internal_comments}</p>
                </div>
              )}

              <div className="pt-4 border-t border-gray-200">
                <div className="flex items-center text-sm text-gray-500">
                  <Calendar className="h-4 w-4 mr-1" />
                  Créé le {new Date(product.created_at).toLocaleDateString('fr-FR', {
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit'
                  })}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Étiquette imprimable (QR Code + référence) */}
          {product.reference && (
            <Card>
              <CardHeader>
                <h2 className="text-xl font-semibold">Étiquette</h2>
              </CardHeader>
              <CardContent>
                <ProductLabel
                  name={product.name}
                  reference={product.reference}
                  brandName={product.brand?.name}
                />
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      {/* Modale de validation par scan */}
      <Modal
        isOpen={showScanModal}
        onClose={() => setShowScanModal(false)}
        title="Valider par scan"
      >
        <div className="space-y-3">
          <p className="text-sm text-gray-600">
            Vise le QR Code de l'étiquette de cet article{product.barcode ? ` (${product.barcode})` : ''}.
          </p>
          <BarcodeScanner onDetected={handleScanValidate} />
          {scanError && (
            <p className="text-sm text-red-600">{scanError}</p>
          )}
        </div>
      </Modal>

      {showDirectSaleModal && (
        <DirectB2BSaleModal
          productId={productId}
          defaultPrice={product.sale_price}
          onClose={() => setShowDirectSaleModal(false)}
          onSuccess={() => {
            setShowDirectSaleModal(false);
            // Recharge entièrement (pas un simple patch de status) : le
            // nouvel encart "Détails de la vente" a besoin de
            // reserved_by_order_id, posé par admin_record_direct_b2b_sale
            // mais absent de l'état local optimiste précédent.
            fetchProduct();
            onProductUpdate?.();
          }}
        />
      )}

      {lightboxOpen && product.images.length > 0 && (
        <ImageLightbox
          images={product.images}
          index={currentImageIndex}
          onIndexChange={setCurrentImageIndex}
          onClose={() => setLightboxOpen(false)}
          alt={product.name}
        />
      )}

      {showPoster && (
        <ProductPosterModal
          name={product.name}
          brand={product.brand?.name}
          conditionLabel={product.condition ? formatCondition(product.condition) : null}
          price={product.sale_price}
          originalPrice={(product as unknown as { original_price?: number | null }).original_price}
          imageUrl={product.images[(product as unknown as { main_image_index?: number }).main_image_index ?? 0] || product.images[0]}
          reference={product.b2b_reference || product.product_code}
          onClose={() => setShowPoster(false)}
        />
      )}

      {zoomedDefectIndex !== null && product.defect_images && (
        <ImageLightbox
          images={product.defect_images}
          index={zoomedDefectIndex}
          onIndexChange={setZoomedDefectIndex}
          onClose={() => setZoomedDefectIndex(null)}
          alt="Défaut agrandi"
        />
      )}
    </div>
  );
};