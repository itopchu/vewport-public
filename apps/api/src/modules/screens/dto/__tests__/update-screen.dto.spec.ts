import { plainToInstance } from 'class-transformer';
import { UpdateScreenDto } from '../update-screen.dto';

/**
 * Regression: CreateScreenDto used to declare class-property defaults for
 * orientation / resolutionW / resolutionH. Because UpdateScreenDto extends
 * PartialType(CreateScreenDto), those defaults were inherited — so a PATCH
 * body like { name: 'foo' } would be deserialised into an UpdateScreenDto
 * with orientation=LANDSCAPE, resolutionW=1920, resolutionH=1080 sneaked
 * in. The screens service then saw those as defined values and silently
 * overwrote stored portrait screens to landscape on any unrelated save.
 *
 * This is the corruption test: instantiating UpdateScreenDto from a PATCH
 * body MUST NOT introduce phantom defaults.
 */
describe('UpdateScreenDto', () => {
  it('does not inject default orientation / resolution when the PATCH body omits them', () => {
    const dto = plainToInstance(UpdateScreenDto, { name: 'Renamed screen' });

    expect(dto.name).toBe('Renamed screen');
    expect(dto.orientation).toBeUndefined();
    expect(dto.resolutionW).toBeUndefined();
    expect(dto.resolutionH).toBeUndefined();
  });

  it('preserves explicitly-provided orientation / resolution', () => {
    const dto = plainToInstance(UpdateScreenDto, {
      orientation: 'portrait',
      resolutionW: 1080,
      resolutionH: 1920,
    });

    expect(dto.orientation).toBe('portrait');
    expect(dto.resolutionW).toBe(1080);
    expect(dto.resolutionH).toBe(1920);
  });

  it('also leaves unrelated optional fields undefined when omitted', () => {
    const dto = plainToInstance(UpdateScreenDto, { slug: 'lobby-1' });

    expect(dto.slug).toBe('lobby-1');
    expect(dto.enabled).toBeUndefined();
    expect(dto.forceFullscreen).toBeUndefined();
    expect(dto.currentGroupId).toBeUndefined();
    expect(dto.metadata).toBeUndefined();
  });

  it('leaves forceFullscreen undefined when the PATCH body omits it (no phantom default)', () => {
    const dto = plainToInstance(UpdateScreenDto, { name: 'Renamed screen' });

    expect(dto.forceFullscreen).toBeUndefined();
  });

  it('preserves an explicitly-provided forceFullscreen (both true and false)', () => {
    expect(
      plainToInstance(UpdateScreenDto, { forceFullscreen: true }).forceFullscreen,
    ).toBe(true);
    expect(
      plainToInstance(UpdateScreenDto, { forceFullscreen: false }).forceFullscreen,
    ).toBe(false);
  });
});
