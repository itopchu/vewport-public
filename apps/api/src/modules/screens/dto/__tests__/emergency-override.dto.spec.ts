import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { EmergencyOverrideDto } from '../emergency-override.dto';

/**
 * EmergencyOverrideDto validation contract.
 *
 * The DTO only enforces SHAPE (string, http(s) URL, <=2048 chars) and
 * accepts `null` to clear the override. The SSRF guard (`isPublicUrl`)
 * that rejects private/loopback/link-local hosts lives in
 * ScreensService, so a private-but-well-formed URL still passes DTO
 * validation here — that is intentional and asserted below.
 */
describe('EmergencyOverrideDto', () => {
  async function validateBody(body: unknown): Promise<string[]> {
    const dto = plainToInstance(EmergencyOverrideDto, body);
    const errors = await validate(dto);
    return errors.map((e) => e.property);
  }

  it('accepts a public https URL', async () => {
    expect(await validateBody({ url: 'https://alerts.example.com/evac' })).toEqual([]);
  });

  it('accepts null to clear the override', async () => {
    const dto = plainToInstance(EmergencyOverrideDto, { url: null });
    expect(await validate(dto)).toEqual([]);
    expect(dto.url).toBeNull();
  });

  it('rejects a non-URL string', async () => {
    expect(await validateBody({ url: 'not a url' })).toContain('url');
  });

  it('rejects a protocol-relative / no-protocol URL', async () => {
    expect(await validateBody({ url: 'example.com/page' })).toContain('url');
  });

  it('rejects a non-http(s) scheme', async () => {
    expect(await validateBody({ url: 'ftp://example.com/file' })).toContain('url');
  });

  it('rejects a URL longer than 2048 chars', async () => {
    const long = 'https://example.com/' + 'a'.repeat(2100);
    expect(await validateBody({ url: long })).toContain('url');
  });

  it('does NOT reject a private-host URL at the DTO layer (SSRF is service-side)', async () => {
    // Well-formed http(s) URL pointing at a private host — passes shape
    // validation; ScreensService.setEmergencyOverride is responsible for
    // the isPublicUrl rejection.
    expect(await validateBody({ url: 'http://192.168.1.10/panel' })).toEqual([]);
  });
});
