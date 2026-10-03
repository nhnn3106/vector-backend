package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.*;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.util.UUID;

@Service
public class CancellationPolicyService {
    public static final String POLICY_VERSION = "CANCEL_POLICY_V1";
    public static final String CURRENCY = "VND";

    public record ActorContext(
            UUID userId,
            CancellationInitiatorType initiatorType,
            boolean internalSystem,
            boolean authoritativeDriverIncident
    ) {}

    public record StageDecision(CancellationStage stage, CancellationStageSource source) {}

    public StageDecision deriveCancellationStage(ShipmentUnit unit) {
        ShipmentUnitStatus status = unit.getStatus();
        PickupProgress progress = unit.getPickupProgress() == null
                ? PickupProgress.UNKNOWN
                : unit.getPickupProgress();

        if (status == ShipmentUnitStatus.PICKED_UP
                || status == ShipmentUnitStatus.IN_TRANSIT
                || status == ShipmentUnitStatus.RETURNING
                || progress == PickupProgress.COMPLETED) {
            return new StageDecision(CancellationStage.AFTER_PICKUP, source(progress));
        }
        if (progress == PickupProgress.ARRIVED) {
            return new StageDecision(CancellationStage.ARRIVED_PICKUP, CancellationStageSource.AUTHORITATIVE);
        }
        if (progress == PickupProgress.EN_ROUTE) {
            return new StageDecision(CancellationStage.EN_ROUTE_TO_PICKUP, CancellationStageSource.AUTHORITATIVE);
        }
        if (status == ShipmentUnitStatus.CREATED && unit.getDriverId() == null) {
            return new StageDecision(CancellationStage.BEFORE_ASSIGNMENT, source(progress));
        }
        if (status == ShipmentUnitStatus.PICKING_UP && progress == PickupProgress.UNKNOWN) {
            // Safest existing C1 behavior is still pre-pickup cancellation. Do
            // not invent ARRIVED precision for legacy PICKING_UP rows.
            return new StageDecision(CancellationStage.EN_ROUTE_TO_PICKUP, CancellationStageSource.LEGACY_INFERRED);
        }
        return new StageDecision(CancellationStage.ASSIGNED, source(progress));
    }

    public StageDecision deriveLegacyOrderStage(fit.iuh.se.orderservice.entities.Order order) {
        return switch (order.getStatus()) {
            case PAYMENT_PENDING -> throw new fit.iuh.se.orderservice.exception.ConflictException("ORDER_PAYMENT_PENDING");
            case CREATED -> new StageDecision(CancellationStage.BEFORE_ASSIGNMENT, CancellationStageSource.LEGACY_INFERRED);
            case PICKED_UP, PARTIALLY_PICKED_UP, IN_TRANSIT, PARTIALLY_IN_TRANSIT, RETURNING ->
                    new StageDecision(CancellationStage.AFTER_PICKUP, CancellationStageSource.LEGACY_INFERRED);
            case PICKING_UP -> new StageDecision(CancellationStage.EN_ROUTE_TO_PICKUP, CancellationStageSource.LEGACY_INFERRED);
            default -> new StageDecision(CancellationStage.ASSIGNED, CancellationStageSource.LEGACY_INFERRED);
        };
    }

    public FaultParty deriveFaultParty(CancellationReason reason, ActorContext actor) {
        return switch (reason) {
            case MERCHANT_REQUEST -> FaultParty.MERCHANT;
            case CUSTOMER_CHANGED_MIND -> actor.initiatorType() == CancellationInitiatorType.MERCHANT
                    ? FaultParty.MERCHANT
                    : actor.initiatorType() == CancellationInitiatorType.CUSTOMER
                            ? FaultParty.CUSTOMER : FaultParty.UNDETERMINED;
            case DRIVER_INCIDENT -> actor.authoritativeDriverIncident()
                    ? FaultParty.DRIVER : FaultParty.UNDETERMINED;
            case SYSTEM_FAILURE -> actor.internalSystem()
                    ? FaultParty.SYSTEM : FaultParty.UNDETERMINED;
            default -> FaultParty.UNDETERMINED;
        };
    }

    public BigDecimal feeAmount() {
        return BigDecimal.ZERO;
    }

    public BigDecimal driverCompensationAmount() {
        return BigDecimal.ZERO;
    }

    private CancellationStageSource source(PickupProgress progress) {
        return progress == PickupProgress.UNKNOWN
                ? CancellationStageSource.LEGACY_INFERRED
                : CancellationStageSource.AUTHORITATIVE;
    }
}
