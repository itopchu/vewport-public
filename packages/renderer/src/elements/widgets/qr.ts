import QRCode from 'qrcode';
import type { QrWidgetConfig } from '@vewport/shared-types';
import { ensureHostLayout, shallowConfigKey } from './common';

const STORED_KEY = 'widgetQrKey';

function pickSize(el: HTMLElement): number {
  const rect = el.getBoundingClientRect();
  const side = Math.max(64, Math.min(rect.width, rect.height) || 256);
  return Math.floor(side);
}

export function applyQrWidget(el: HTMLElement, config: QrWidgetConfig): void {
  const nextKey = shallowConfigKey(config);
  const currentKey = el.dataset[STORED_KEY];
  if (currentKey === nextKey) return;

  ensureHostLayout(el);
  el.style.backgroundColor = config.backgroundColor ?? '#ffffff';
  el.style.padding = '12px';

  let img = el.querySelector<HTMLImageElement>('img[data-qr-src]');
  if (!img) {
    img = document.createElement('img');
    img.dataset.qrSrc = '1';
    img.alt = 'QR code';
    img.style.width = '100%';
    img.style.height = '100%';
    img.style.objectFit = 'contain';
    img.style.imageRendering = 'pixelated';
    el.replaceChildren(img);
  }

  // Eagerly mark the key so a re-entry with the same config short-circuits
  // before the async toDataURL resolves. On failure we clear the key so a
  // subsequent patch can retry.
  el.dataset[STORED_KEY] = nextKey;
  const width = pickSize(el);
  QRCode.toDataURL(config.text || ' ', {
    width,
    margin: 1,
    errorCorrectionLevel: config.errorCorrection ?? 'M',
    color: {
      dark: config.foregroundColor ?? '#000000',
      light: config.backgroundColor ?? '#ffffff',
    },
  })
    .then((url) => {
      if (img) img.src = url;
    })
    .catch(() => {
      // Surface as a debug outline if QR generation fails (invalid text etc.)
      el.style.outline = '2px dashed #f87171';
      delete el.dataset[STORED_KEY];
    });
}
