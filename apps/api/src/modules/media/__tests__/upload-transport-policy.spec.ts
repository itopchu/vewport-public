import { MAX_DIRECT_UPLOAD_BYTES } from '@vewport/shared-types';
import { OWNED_TUS_PART_BYTES, transportReservationBytes } from '../util/owned-tus-store.util';

describe('owned tus creation physical reservation', () => {
  it('reserves source, bounded tail overlap and metadata for small files', () => {
    expect(transportReservationBytes(31612,16384)).toBe(31612*2+16384);
  });
  it('bounds tail overlap by one protocol part for larger files', () => {
    expect(transportReservationBytes(10*1024*1024,16384)).toBe(10*1024*1024+OWNED_TUS_PART_BYTES+16384);
  });
  it('keeps maximum-size source plus overhead inside safe integer arithmetic', () => {
    const value=transportReservationBytes(MAX_DIRECT_UPLOAD_BYTES,1_048_576);
    expect(Number.isSafeInteger(value)).toBe(true);expect(value).toBeGreaterThan(MAX_DIRECT_UPLOAD_BYTES);
  });
  it.each([[0,16384],[Number.NaN,16384],[MAX_DIRECT_UPLOAD_BYTES+1,16384],[1,0],[1,1_048_577]])('refuses invalid owner budget (%s,%s)',(bytes,metadata)=>{
    expect(()=>transportReservationBytes(bytes,metadata)).toThrow('Upload transport budget is invalid');
  });
});
