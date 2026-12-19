import { API_URL } from "./chain";

/**
 * The address of an image at a width in px. On-chain media (ipfs://) goes
 * through the API's resizing proxy; plain ids are the demo's Unsplash photos.
 */
export function mediaUrl(ref: string, w = 640) {
  if (ref.startsWith("ipfs://")) return `${API_URL}/v1/media/${ref.slice(7).replace(/^ipfs\//, "")}?w=${w}`;
  if (/^(https?:|blob:|data:image\/|\/)/.test(ref)) return ref;
  return `https://images.unsplash.com/photo-${ref}?w=${w}&q=72&auto=format&fit=crop`;
}
