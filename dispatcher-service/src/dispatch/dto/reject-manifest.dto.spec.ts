import { ZodError } from 'zod';
import {
  parseRejectManifestBody,
  REJECTION_REASON_CODES,
} from './reject-manifest.dto';

describe('Reject manifest body contract', () => {
  it.each([undefined, null, {}])(
    'keeps a missing body (%p) compatible as UNSPECIFIED',
    (body) => {
      expect(parseRejectManifestBody(body)).toEqual({
        reasonCode: 'UNSPECIFIED',
        reasonNote: null,
      });
    },
  );

  it.each(REJECTION_REASON_CODES.filter((code) => code !== 'OTHER'))(
    'accepts %s without a note',
    (reasonCode) => {
      expect(parseRejectManifestBody({ reasonCode })).toEqual({
        reasonCode,
        reasonNote: null,
      });
    },
  );

  it('trims the note and accepts a note without a code as UNSPECIFIED', () => {
    expect(parseRejectManifestBody({ reasonNote: '  hẻm nhỏ  ' })).toEqual({
      reasonCode: 'UNSPECIFIED',
      reasonNote: 'hẻm nhỏ',
    });
  });

  it('accepts OTHER with a note and a 500-character note', () => {
    expect(
      parseRejectManifestBody({
        reasonCode: 'OTHER',
        reasonNote: 'x'.repeat(500),
      }),
    ).toEqual({ reasonCode: 'OTHER', reasonNote: 'x'.repeat(500) });
  });

  it.each([
    ['OTHER without note', { reasonCode: 'OTHER' }],
    ['OTHER with blank note', { reasonCode: 'OTHER', reasonNote: '   ' }],
    ['unknown code', { reasonCode: 'TOO_HOT' }],
    ['non-string code', { reasonCode: 1 }],
    ['non-string note', { reasonNote: 42 }],
    ['oversized note', { reasonNote: 'x'.repeat(501) }],
    ['blank note', { reasonNote: '' }],
    ['unknown field', { reasonCode: 'UNSPECIFIED', driverId: 'x' }],
    ['array body', []],
  ])('rejects %s', (_label, body) => {
    expect(() => parseRejectManifestBody(body)).toThrow(ZodError);
  });
});
