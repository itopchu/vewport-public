import 'reflect-metadata';
import { isHlsUrl } from '../workers/livestream-snapshot.processor';

describe('isHlsUrl', () => {
  it('accepts .m3u8 playlists', () => {
    expect(isHlsUrl('https://stream.example/live/master.m3u8')).toBe(true);
    expect(isHlsUrl('https://stream.example/live/master.m3u8?token=abc')).toBe(true);
  });

  it('accepts .mpd manifests', () => {
    expect(isHlsUrl('https://stream.example/live/manifest.mpd')).toBe(true);
  });

  it('accepts CDN slug paths containing /hls/ or /manifest', () => {
    expect(isHlsUrl('https://stream.example/hls/4f2a3')).toBe(true);
    expect(isHlsUrl('https://stream.example/manifest/4f2a3')).toBe(true);
  });

  it('rejects YouTube / Vimeo / arbitrary webpages', () => {
    expect(isHlsUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(false);
    expect(isHlsUrl('https://vimeo.com/76979871')).toBe(false);
    expect(isHlsUrl('https://example.com/some-page')).toBe(false);
  });

  it('rejects malformed URLs without throwing', () => {
    expect(isHlsUrl('not-a-url')).toBe(false);
    expect(isHlsUrl('')).toBe(false);
  });
});
