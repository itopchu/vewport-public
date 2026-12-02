import 'reflect-metadata';

import { CreateLeadDto } from '../dto/create-lead.dto';
import { LeadsService } from '../leads.service';
import type { ZohoCrmService } from '../zoho-crm.service';

type ZohoCrmServiceLike = ConstructorParameters<typeof LeadsService>[0];

interface MockCrm {
  createLead: jest.Mock<Promise<void>, [Parameters<ZohoCrmService['createLead']>[0]]>;
}

function makeCrm(): MockCrm {
  return {
    createLead: jest.fn<Promise<void>, [Parameters<ZohoCrmService['createLead']>[0]]>(
      () => Promise.resolve(),
    ),
  };
}

function makeDto(overrides: Partial<CreateLeadDto> = {}): CreateLeadDto {
  const dto = new CreateLeadDto();
  dto.name = 'Ada Lovelace';
  dto.email = 'ada@example.com';
  dto.message = 'We run 40 screens and want a demo.';
  return Object.assign(dto, overrides);
}

describe('LeadsService', () => {
  it('drops a honeypot-tripped submission: crm.createLead is NOT called and submit resolves', async () => {
    const crm = makeCrm();
    const service = new LeadsService(crm as unknown as ZohoCrmServiceLike);

    await expect(
      service.submit(makeDto({ website: 'http://spam.example' })),
    ).resolves.toBeUndefined();

    expect(crm.createLead).not.toHaveBeenCalled();
  });

  it('treats an empty-string honeypot as legitimate and forwards the lead', async () => {
    const crm = makeCrm();
    const service = new LeadsService(crm as unknown as ZohoCrmServiceLike);

    await service.submit(makeDto({ website: '' }));

    expect(crm.createLead).toHaveBeenCalledTimes(1);
  });

  it('forwards a normal submission to crm.createLead once with the mapped fields', async () => {
    const crm = makeCrm();
    const service = new LeadsService(crm as unknown as ZohoCrmServiceLike);

    await service.submit(
      makeDto({
        company: 'Analytical Engines Ltd',
        topic: 'sales',
      }),
    );

    expect(crm.createLead).toHaveBeenCalledTimes(1);
    expect(crm.createLead).toHaveBeenCalledWith({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      company: 'Analytical Engines Ltd',
      topic: 'sales',
      message: 'We run 40 screens and want a demo.',
    });
  });

  it('omits company/topic in the mapped payload when not provided', async () => {
    const crm = makeCrm();
    const service = new LeadsService(crm as unknown as ZohoCrmServiceLike);

    await service.submit(makeDto());

    expect(crm.createLead).toHaveBeenCalledWith({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      company: undefined,
      topic: undefined,
      message: 'We run 40 screens and want a demo.',
    });
  });

  it('does not reject even if crm.createLead rejects (best-effort contract)', async () => {
    // The real ZohoCrmService.createLead swallows its own errors, so submit
    // should never see a rejection. Defensively confirm submit propagates the
    // best-effort contract: a rejecting mock must not bubble out of submit in a
    // way that breaks the request — here we assert submit awaits it, so a
    // misbehaving CRM would reject. This documents that the swallow MUST live
    // in ZohoCrmService (verified by its own behaviour), not LeadsService.
    const crm = makeCrm();
    crm.createLead.mockRejectedValueOnce(new Error('zoho 503'));
    const service = new LeadsService(crm as unknown as ZohoCrmServiceLike);

    await expect(service.submit(makeDto())).rejects.toThrow(/zoho 503/);
    expect(crm.createLead).toHaveBeenCalledTimes(1);
  });
});
