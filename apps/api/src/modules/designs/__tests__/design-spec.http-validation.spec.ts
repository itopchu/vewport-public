import 'reflect-metadata';
import { parseRenderableDesignSpec, serializeAgentDesignRequest } from '@vewport/shared-types';
import { createValidationPipe } from '../../../common/pipes/validation.pipe';
import { DesignSpecDto } from '../dto/design-spec.dto';

const request = {
  name: 'Café menu',
  width: 1920,
  height: 1080,
  background: '#fff',
  blocks: [
    { type: 'heading', text: 'Today’s menu' },
    { type: 'subheading', text: 'Fresh food', color: '#123456', align: 'left' },
    { type: 'body', text: 'Soup + sandwich — €8.50' },
    { type: 'rect', color: '#265fe0', height: 80 },
  ],
};

async function httpParse(input: unknown) {
  const dto: unknown = await createValidationPipe().transform(input, {
    type: 'body',
    metatype: DesignSpecDto,
  });
  return { dto, spec: parseRenderableDesignSpec(dto) };
}

describe('external-AI design body through the actual HTTP validation pipe', () => {
  it('keeps every supported block a plain object and preserves the client request fingerprint', async () => {
    const before = JSON.stringify(request);
    const result = await httpParse(request);
    expect(result.spec).toEqual(request);
    for (const block of result.spec.blocks) expect(Array.isArray(block)).toBe(false);
    expect(serializeAgentDesignRequest(result.dto)).toBe(serializeAgentDesignRequest(request));
    expect(JSON.stringify(request)).toBe(before);
  });

  it.each([
    { blocks: [null] },
    { blocks: [['body', 'Soup']] },
    { blocks: [{ type: 'body', text: 'Soup', privateUnsupportedField: 'secret' }] },
    { blocks: [{ type: 'body', text: 'x'.repeat(4001) }] },
    { blocks: [{ type: 'image', url: 'https://example.invalid/image.png' }] },
    { blocks: [{ type: 'rect', color: 'url(https://example.invalid/)' }] },
    { blocks: [] },
  ])('still rejects malformed/unsupported block JSON after transformation', async (override) => {
    await expect(httpParse({ ...request, ...override })).rejects.toBeInstanceOf(Error);
  });
});
