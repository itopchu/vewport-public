import { BadRequestException } from '@nestjs/common';
import type { DesignSpec } from '@vewport/shared-types';
import { DesignsService } from '../designs.service';
import { Design } from '../entities/design.entity';

function fixture() {
  const create = jest.fn(async (..._args: Parameters<DesignsService['create']>) => Object.assign(new Design(), { id: 'fixture-design', name: 'Menu' }));
  // Actual service entry method; only its persistence/logging boundaries are synthetic.
  const service = { create, logger: { log: jest.fn() } } as unknown as DesignsService;
  return { create, invoke: (input: unknown) => DesignsService.prototype.createFromSpec.call(service, 'fixture-org', 'fixture-user', input as DesignSpec) };
}
const valid = { name: 'Menu', blocks: [{ type: 'body', text: 'Soup' }] };

describe('Agent design validation before persistence', () => {
  it.each([
    null, { ...valid, name: '  ' }, { ...valid, width: 319 }, { ...valid, height: 240.5 },
    { ...valid, blocks: [null] }, { ...valid, blocks: [['body', 'Soup']] },
    { ...valid, blocks: [{ type: 'body', text: 'x'.repeat(4001) }] },
    { ...valid, blocks: [{ type: 'body', text: 'Soup', align: 'justify' }] },
    { ...valid, blocks: [{ type: 'body', text: 'Soup', source: { secret: 'synthetic-only' } }] },
    { ...valid, blocks: [{ type: 'rect', color: '#fff', height: -1 }] },
    { ...valid, blocks: [{ type: 'rect', color: '#fff', height: Infinity }] },
    { ...valid, blocks: [{ type: 'rect', color: 'url(https://synthetic.invalid/)' }] },
    { ...valid, blocks: [{ type: 'rect', color: ' #fff' }] },
    { ...valid, blocks: [{ type: 'image', url: 'https://synthetic.invalid/image.png' }] },
    { ...valid, blocks: Array.from({ length: 8 }, () => ({ type: 'body', text: 'Menu row' })) },
  ])('rejects malformed or overflowing input with 400 and no create', async input => {
    const f = fixture();
    await expect(f.invoke(input)).rejects.toBeInstanceOf(BadRequestException);
    expect(f.create).not.toHaveBeenCalled();
  });

  it('preserves authority and supported text while normalizing the saved name', async () => {
    const f = fixture();
    await expect(f.invoke({ name: '  Café menu  ', width: 320, height: 240, blocks: [{ type: 'heading', text: 'Today’s menu' }, { type: 'body', text: 'Soup' }] })).resolves.toMatchObject({ id: 'fixture-design' });
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.create.mock.calls[0]?.slice(0, 3)).toEqual(['fixture-org', 'fixture-user', { name: 'Café menu', width: 320, height: 240 }]);
  });
});
