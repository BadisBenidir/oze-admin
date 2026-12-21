import { supabase } from '../lib/supabase';

/**
 * Recadrage des photos Aucnet : le logo « AUCNET » est en haut à droite
 * (~5 % de la hauteur) et « Brand Auction » en bas à gauche (~5 %). On retire
 * une bande en haut et en bas, sur toute la largeur.
 */
const CROP_TOP = 0.07;
const CROP_BOTTOM = 0.065;
/** Dossier des versions recadrées : sert aussi à ne jamais recadrer deux fois. */
export const CROPPED_FOLDER = 'sourcing-crops';

export const isAlreadyCropped = (url: string): boolean => url.includes(`/${CROPPED_FOLDER}/`);

const loadImage = async (url: string): Promise<ImageBitmap> => {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Téléchargement impossible (${res.status})`);
  return createImageBitmap(await res.blob());
};

/** Recadre une photo et renvoie l'URL publique de la nouvelle version. */
export const cropAucnetPhoto = async (url: string, itemId: string): Promise<string> => {
  const img = await loadImage(url);
  const top = Math.round(img.height * CROP_TOP);
  const height = img.height - top - Math.round(img.height * CROP_BOTTOM);
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas indisponible');
  ctx.drawImage(img, 0, top, img.width, height, 0, 0, img.width, height);
  img.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
  if (!blob) throw new Error('Encodage impossible');
  const path = `${CROPPED_FOLDER}/${itemId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
  const { error } = await supabase.storage.from('products-images').upload(path, blob, { cacheControl: '3600', upsert: false, contentType: 'image/jpeg' });
  if (error) throw new Error(error.message);
  return supabase.storage.from('products-images').getPublicUrl(path).data.publicUrl;
};

/**
 * Recadre toutes les photos (pas encore recadrées) des pièces données et
 * remplace leurs URLs dans b2b_sourcing_items.photos. Les originaux restent
 * dans le stockage et sur la fiche produit (non modifiée).
 */
export const cropSourcingItemsPhotos = async (
  items: { id: string; photos: string[] }[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ cropped: number; failed: number }> => {
  const total = items.reduce((n, it) => n + it.photos.filter((u) => !isAlreadyCropped(u)).length, 0);
  let done = 0;
  let cropped = 0;
  let failed = 0;
  for (const item of items) {
    if (!item.photos.some((u) => !isAlreadyCropped(u))) continue;
    const next: string[] = [];
    for (const url of item.photos) {
      if (isAlreadyCropped(url)) {
        next.push(url);
        continue;
      }
      try {
        next.push(await cropAucnetPhoto(url, item.id));
        cropped += 1;
      } catch (err) {
        console.error('Recadrage échoué:', url, err);
        next.push(url);
        failed += 1;
      }
      done += 1;
      onProgress?.(done, total);
    }
    const { error } = await supabase.from('b2b_sourcing_items').update({ photos: next }).eq('id', item.id);
    if (error) throw new Error(error.message);
  }
  return { cropped, failed };
};
