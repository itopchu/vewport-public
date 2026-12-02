import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ImportFromUrlDto } from '../import-from-url.dto';

describe('ImportFromUrlDto', () => {
  async function propertiesWithErrors(body: unknown): Promise<string[]> {
    const dto = plainToInstance(ImportFromUrlDto, body);
    const errors = await validate(dto);
    return errors.map((error) => error.property);
  }

  it('accepts a public http(s) import URL', async () => {
    await expect(
      propertiesWithErrors({ url: 'https://cdn.example.com/poster.png' }),
    ).resolves.toEqual([]);
  });

  it.each([
    'http://127.0.0.1/secret',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/secret',
    'http://service.local/poster.png',
  ])('rejects a private or local host before service dispatch (%s)', async (url) => {
    await expect(propertiesWithErrors({ url })).resolves.toContain('url');
  });
});
