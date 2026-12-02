import { BadRequestException } from '@nestjs/common';

const lookupMock = jest.fn();
jest.mock('node:dns/promises', () => ({
  lookup: (...args: unknown[]) => lookupMock(...args),
}));

// Imported AFTER the mock is registered.
import { assertHostResolvesPublic } from '../assert-host-resolves-public';
import { resolvePublicAddress } from '../resolve-public-address.util';

describe('assertHostResolvesPublic', () => {
  beforeEach(() => {
    lookupMock.mockReset();
  });

  it('passes a hostname that resolves to a public IPv4', async () => {
    lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    await expect(
      assertHostResolvesPublic('https://example.com/feed'),
    ).resolves.toBeUndefined();
  });

  it('rejects a hostname that resolves to a private IPv4 (DNS rebinding)', async () => {
    lookupMock.mockResolvedValue([{ address: '10.0.0.5', family: 4 }]);
    await expect(
      assertHostResolvesPublic('https://rebind.attacker.test/'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects when ANY resolved record is private (mixed result set)', async () => {
    lookupMock.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '169.254.169.254', family: 4 }, // cloud metadata
    ]);
    await expect(
      assertHostResolvesPublic('https://mixed.attacker.test/'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a hostname resolving to a loopback IPv6', async () => {
    lookupMock.mockResolvedValue([{ address: '::1', family: 6 }]);
    await expect(
      assertHostResolvesPublic('https://v6.attacker.test/'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects when resolution fails entirely', async () => {
    lookupMock.mockRejectedValue(new Error('ENOTFOUND'));
    await expect(
      assertHostResolvesPublic('https://nxdomain.attacker.test/'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects when resolution returns no records', async () => {
    lookupMock.mockResolvedValue([]);
    await expect(
      assertHostResolvesPublic('https://empty.attacker.test/'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('skips DNS for literal IP hosts (already validated statically)', async () => {
    await expect(
      assertHostResolvesPublic('https://93.184.216.34/'),
    ).resolves.toBeUndefined();
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it('returns the checked address for pinning, with no second resolution',async()=>{
    lookupMock.mockResolvedValueOnce([{address:'93.184.216.34',family:4}]).mockResolvedValueOnce([{address:'127.0.0.1',family:4}]);
    expect(await resolvePublicAddress('https://example.com/a')).toEqual({address:'93.184.216.34',family:4});
    expect(lookupMock).toHaveBeenCalledTimes(1);
  });
  it.each(['http://127.0.0.1/','https://[::1]/','file:///private','https://user:secret@example.com/'])('refuses unsafe literals/embedded credentials before DNS: %s',async url=>{
    await expect(resolvePublicAddress(url)).rejects.toBeInstanceOf(BadRequestException);expect(lookupMock).not.toHaveBeenCalled();
  });
  it.each([[{address:'not-an-ip',family:4}],[{address:'127.0.0.1',family:6}],[{address:'2001:4860:4860::8888',family:7}]])('refuses malformed/mismatched DNS answers: %j',async records=>{
    lookupMock.mockResolvedValue(records);await expect(resolvePublicAddress('https://example.com/')).rejects.toBeInstanceOf(BadRequestException);
  });
  it('returns a validated IPv6 address and refuses private IPv4 embedded in IPv6',async()=>{
    lookupMock.mockResolvedValueOnce([{address:'2001:4860:4860::8888',family:6}]);
    expect(await resolvePublicAddress('https://example.com/')).toEqual({address:'2001:4860:4860::8888',family:6});
    lookupMock.mockResolvedValueOnce([{address:'::ffff:7f00:1',family:6}]);await expect(resolvePublicAddress('https://example.com/')).rejects.toBeInstanceOf(BadRequestException);
  });
  it('stops waiting for aborted DNS and never exposes a later private answer',async()=>{
    let finish:((value:unknown)=>void)|undefined;lookupMock.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
    const controller=new AbortController(),pending=resolvePublicAddress('https://example.com/',controller.signal);
    controller.abort();await expect(pending).rejects.toBeInstanceOf(BadRequestException);finish?.([{address:'127.0.0.1',family:4}]);
  });
});
