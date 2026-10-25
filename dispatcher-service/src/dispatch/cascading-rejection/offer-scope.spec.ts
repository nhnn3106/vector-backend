import { deriveOfferScopes, scopeFingerprint } from './offer-scope';

const parentA = '00000000-0000-4000-8000-00000000000a';
const parentB = '00000000-0000-4000-8000-00000000000b';
const unit1 = '00000000-0000-4000-8000-000000000001';
const unit2 = '00000000-0000-4000-8000-000000000002';
const pickup = (orderId: string, shipmentUnitIds: string[] | null) => ({
  orderId,
  stopType: 'PICKUP',
  shipmentUnitIds,
});

describe('Offer scope derivation', () => {
  it('collapses repeated pickup stops of one parent into a sorted unique unit set', () => {
    const [scope] = deriveOfferScopes([
      pickup(parentA, [unit2]),
      pickup(parentA, [unit1, unit2]),
      { orderId: parentA, stopType: 'DELIVERY', shipmentUnitIds: [unit1] },
    ]);
    expect(scope).toEqual({
      parentOrderId: parentA,
      shipmentUnitIds: [unit1, unit2],
      scopeStatus: 'KNOWN',
      scopeFingerprint: scopeFingerprint(parentA, [unit1, unit2]),
    });
  });

  it('returns one scope per parent in sorted parent order', () => {
    const scopes = deriveOfferScopes([
      pickup(parentB, [unit2]),
      pickup(parentA, [unit1]),
    ]);
    expect(scopes.map((scope) => scope.parentOrderId)).toEqual([
      parentA,
      parentB,
    ]);
  });

  it('normalizes case so equal scopes share one fingerprint', () => {
    const [upper] = deriveOfferScopes([
      pickup(parentA.toUpperCase(), [unit1.toUpperCase()]),
    ]);
    const [lower] = deriveOfferScopes([pickup(parentA, [unit1])]);
    expect(upper.scopeFingerprint).toBe(lower.scopeFingerprint);
  });

  it.each([null, []])(
    'marks a parent with an unmapped pickup stop (%p) as UNIT_SCOPE_UNKNOWN',
    (units) => {
      const [scope] = deriveOfferScopes([
        pickup(parentA, [unit1]),
        pickup(parentA, units),
      ]);
      expect(scope).toMatchObject({
        scopeStatus: 'UNIT_SCOPE_UNKNOWN',
        scopeFingerprint: null,
        shipmentUnitIds: [],
      });
    },
  );

  it('gives disjoint unit sets of the same parent different fingerprints', () => {
    expect(scopeFingerprint(parentA, [unit1])).not.toBe(
      scopeFingerprint(parentA, [unit2]),
    );
    expect(scopeFingerprint(parentA, [unit1])).toMatch(/^[a-f0-9]{64}$/);
  });
});
