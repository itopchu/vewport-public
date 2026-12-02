import { afterEach, describe, expect, it, vi } from 'vitest';
import QRCode from 'qrcode';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer, widget } from './fixtures';

describe('renderDesignToDOM — QR widget', () => {
  let host: HTMLDivElement;

  afterEach(() => {
    host?.remove();
    vi.restoreAllMocks();
  });

  it('generates a data URL and writes it to the <img> src', async () => {
    const spy = vi
      .spyOn(QRCode, 'toDataURL' as never)
      .mockResolvedValue('data:image/png;base64,AAAA' as never) as unknown as ReturnType<
        typeof vi.fn
      >;
    host = mountContainer();
    const design = makeDesign(1920, 1080, [
      widget({
        id: 'qr-1',
        elementType: 'widget_qr',
        config: {
          text: 'https://vewport.local',
          foregroundColor: '#000000',
          backgroundColor: '#ffffff',
          errorCorrection: 'M',
        },
        width: 240,
        height: 240,
      }),
    ]);
    const handle = renderDesignToDOM(design, host);
    expect(spy).toHaveBeenCalledOnce();
    expect(spy.mock.calls[0]?.[0]).toBe('https://vewport.local');
    await vi.waitFor(() => {
      const img = handle
        .getElementById('qr-1')
        ?.querySelector<HTMLImageElement>('img[data-qr-src]');
      expect(img?.src).toBe('data:image/png;base64,AAAA');
    });
    handle.dispose();
  });

  it('does not re-generate when config.text is unchanged on patch', async () => {
    const spy = vi
      .spyOn(QRCode, 'toDataURL')
      .mockResolvedValue('data:image/png;base64,BBBB');
    host = mountContainer();
    const first = makeDesign(1920, 1080, [
      widget({
        id: 'qr-2',
        elementType: 'widget_qr',
        config: {
          text: 'hello',
          foregroundColor: '#000',
          backgroundColor: '#fff',
          errorCorrection: 'M',
        },
      }),
    ]);
    const handle = renderDesignToDOM(first, host);
    await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());

    // Same config — patch should be a no-op.
    handle.update(first);
    expect(spy).toHaveBeenCalledOnce();

    // Text change — patch should regenerate.
    const second = makeDesign(1920, 1080, [
      widget({
        id: 'qr-2',
        elementType: 'widget_qr',
        config: {
          text: 'world',
          foregroundColor: '#000',
          backgroundColor: '#fff',
          errorCorrection: 'M',
        },
      }),
    ]);
    handle.update(second);
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    expect(spy.mock.calls[1]?.[0]).toBe('world');
    handle.dispose();
  });
});
