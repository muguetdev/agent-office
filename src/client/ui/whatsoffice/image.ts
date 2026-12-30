// A picture in a WhatsOffice message (see server/whatsoffice/images.ts), in its bubble in the 💬
// WhatsOffice tab: shown small, opened full size in a tab of its own when clicked, and a line saying
// so when the office no longer keeps it.
import type { WoImage } from '../../../shared/protocol';
import { h } from '../dom';
import { L } from '../../i18n';

export function woPicture(img: WoImage, src: string): HTMLElement {
  const pic = h('img.wo-img', { src, alt: L.whatsoffice.photo, loading: 'lazy', decoding: 'async' }) as HTMLImageElement;
  const link = h('a.wo-img-link', { href: src, target: '_blank', rel: 'noopener noreferrer', title: L.whatsoffice.openImage }, pic);
  pic.addEventListener('error', () => link.replaceWith(h('span.wo-img-gone', {}, L.whatsoffice.imageGone)), { once: true });
  link.dataset.image = img.id;
  return link;
}

/** A message's text as the list previews it: a picture sent alone reads as one. */
export const previewText = (text: string, image: unknown) => text.replace(/\s+/g, ' ') || (image ? L.whatsoffice.photo : '');
