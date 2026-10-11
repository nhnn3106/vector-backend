package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.*;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;

class CancellationPolicyServiceTest {
    private final CancellationPolicyService policy = new CancellationPolicyService();

    @Test
    void derivesEverySupportedPickupStageWithoutInventingLegacyPrecision() {
        assertStage(unit(ShipmentUnitStatus.CREATED, PickupProgress.NOT_STARTED, null),
                CancellationStage.BEFORE_ASSIGNMENT, CancellationStageSource.AUTHORITATIVE);
        assertStage(unit(ShipmentUnitStatus.ASSIGNED, PickupProgress.NOT_STARTED, UUID.randomUUID()),
                CancellationStage.ASSIGNED, CancellationStageSource.AUTHORITATIVE);
        assertStage(unit(ShipmentUnitStatus.PICKING_UP, PickupProgress.EN_ROUTE, UUID.randomUUID()),
                CancellationStage.EN_ROUTE_TO_PICKUP, CancellationStageSource.AUTHORITATIVE);
        assertStage(unit(ShipmentUnitStatus.PICKING_UP, PickupProgress.ARRIVED, UUID.randomUUID()),
                CancellationStage.ARRIVED_PICKUP, CancellationStageSource.AUTHORITATIVE);
        assertStage(unit(ShipmentUnitStatus.PICKING_UP, PickupProgress.UNKNOWN, UUID.randomUUID()),
                CancellationStage.EN_ROUTE_TO_PICKUP, CancellationStageSource.LEGACY_INFERRED);
        assertStage(unit(ShipmentUnitStatus.PICKED_UP, PickupProgress.COMPLETED, UUID.randomUUID()),
                CancellationStage.AFTER_PICKUP, CancellationStageSource.AUTHORITATIVE);
        assertStage(unit(ShipmentUnitStatus.IN_TRANSIT, PickupProgress.COMPLETED, UUID.randomUUID()),
                CancellationStage.AFTER_PICKUP, CancellationStageSource.AUTHORITATIVE);
        assertStage(unit(ShipmentUnitStatus.RETURNING, PickupProgress.UNKNOWN, UUID.randomUUID()),
                CancellationStage.AFTER_PICKUP, CancellationStageSource.LEGACY_INFERRED);
    }

    @Test
    void faultMappingRequiresAuthoritativeEvidenceForDriverAndSystemFaults() {
        CancellationPolicyService.ActorContext merchant = actor(CancellationInitiatorType.MERCHANT, false, false);
        assertEquals(FaultParty.MERCHANT,
                policy.deriveFaultParty(CancellationReason.MERCHANT_REQUEST, merchant));
        assertEquals(FaultParty.MERCHANT,
                policy.deriveFaultParty(CancellationReason.CUSTOMER_CHANGED_MIND, merchant));
        assertEquals(FaultParty.UNDETERMINED,
                policy.deriveFaultParty(CancellationReason.DRIVER_INCIDENT, merchant));
        assertEquals(FaultParty.UNDETERMINED,
                policy.deriveFaultParty(CancellationReason.SYSTEM_FAILURE, merchant));
        assertEquals(FaultParty.DRIVER, policy.deriveFaultParty(CancellationReason.DRIVER_INCIDENT,
                actor(CancellationInitiatorType.DISPATCHER, false, true)));
        assertEquals(FaultParty.SYSTEM, policy.deriveFaultParty(CancellationReason.SYSTEM_FAILURE,
                actor(CancellationInitiatorType.SYSTEM, true, false)));
    }

    @Test
    void c1AlwaysProducesZeroMonetaryAmounts() {
        assertEquals(0, BigDecimal.ZERO.compareTo(policy.feeAmount()));
        assertEquals(0, BigDecimal.ZERO.compareTo(policy.driverCompensationAmount()));
        assertEquals("VND", CancellationPolicyService.CURRENCY);
        assertEquals("CANCEL_POLICY_V1", CancellationPolicyService.POLICY_VERSION);
    }

    private void assertStage(ShipmentUnit unit, CancellationStage stage, CancellationStageSource source) {
        CancellationPolicyService.StageDecision result = policy.deriveCancellationStage(unit);
        assertEquals(stage, result.stage());
        assertEquals(source, result.source());
    }

    private ShipmentUnit unit(ShipmentUnitStatus status, PickupProgress progress, UUID driverId) {
        return ShipmentUnit.builder().status(status).pickupProgress(progress).driverId(driverId).build();
    }

    private CancellationPolicyService.ActorContext actor(
            CancellationInitiatorType type, boolean internal, boolean incident) {
        return new CancellationPolicyService.ActorContext(UUID.randomUUID(), type, internal, incident);
    }
}
