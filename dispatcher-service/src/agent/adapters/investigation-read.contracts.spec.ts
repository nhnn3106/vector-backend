import {
  DriverReadSchema,
  ManifestReadSchema,
  InvestigationSelectionSchema,
  OrderReadSchema,
} from './investigation-read.contracts';

const id = '00000000-0000-4000-8000-000000000001';
const driver = {
  id,
  status: 'AVAILABLE',
  verifyStatus: 'APPROVED',
  accountLocked: false,
  currentVehicleId: id,
};
describe('investigation raw contracts', () => {
  it('accepts explicit UNKNOWN and null upstream facts', () => {
    expect(
      DriverReadSchema.parse({
        ...driver,
        status: 'UNKNOWN',
        currentVehicleId: null,
      }).status,
    ).toBe('UNKNOWN');
  });
  it.each([
    'name',
    'phone',
    'address',
    'lat',
    'lng',
    'plateNumber',
    'password',
    'apiKey',
    'checks',
  ])('rejects unallowlisted %s', (field) => {
    expect(() =>
      DriverReadSchema.parse({ ...driver, [field]: 'secret' }),
    ).toThrow();
  });
  it('requires explicit availability-independent fields', () => {
    expect(() => DriverReadSchema.parse({ id })).toThrow();
  });
  it('rejects malformed identifiers', () => {
    expect(() =>
      DriverReadSchema.parse({ ...driver, id: 'driver_one' }),
    ).toThrow();
  });
  it('rejects PII inside units', () => {
    expect(() =>
      OrderReadSchema.parse({
        id,
        status: 'CREATED',
        serviceType: 'STANDARD',
        paymentStatus: null,
        shipmentUnits: [
          {
            id,
            status: 'CREATED',
            pickupProgress: 'NOT_STARTED',
            driverId: null,
            updatedAt: null,
            address: 'private',
          },
        ],
      }),
    ).toThrow();
  });
  it('rejects fabricated retry limit on manifest', () => {
    expect(() =>
      ManifestReadSchema.parse({
        id,
        status: 'REJECTED',
        serviceType: 'STANDARD',
        offerResolution: 'RETRY_EXHAUSTED',
        offerAttempt: 4,
        driverId: id,
        vehicleId: id,
        excludedDriverIds: [],
        excludedVehicleIds: [],
        stops: [],
        maxRedispatchAttempts: 3,
      }),
    ).toThrow();
  });
  it('rejects duplicate evidence references', () => {
    expect(() =>
      InvestigationSelectionSchema.parse({
        caseRef: 'case_one',
        orderRef: 'order_one',
        candidateRef: 'candidate_one',
        manifestId: id,
        parentOrderId: id,
        shipmentUnitId: id,
        driverId: id,
        vehicleId: id,
        caseEvidenceRef: 'evidence_one',
        orderEvidenceRef: 'evidence_one',
        fleetEvidenceRef: 'evidence_fleet',
        caseToolCallId: id,
        orderToolCallId: id,
      }),
    ).toThrow();
  });
});
