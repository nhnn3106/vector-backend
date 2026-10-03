package fit.iuh.se.orderservice.enums;

/**
 * Operational lifecycle of one physical parcel.  The physical dimensions,
 * weight and handling instructions stay on its referenced OrderItem.
 */
public enum ShipmentUnitStatus {
    CREATED, ASSIGNED, PICKING_UP, PICKED_UP, IN_TRANSIT, DELIVERED,
    DELAYED, AWAITING_DELIVERY_DECISION, RETURNING, RETURNED, CANCELED;

    public boolean isTerminal() {
        return this == DELIVERED || this == RETURNED || this == CANCELED;
    }

    public boolean isLifecycleRegressionFrom(ShipmentUnitStatus currentStatus) {
        int currentRank = lifecycleRank(currentStatus);
        int targetRank = lifecycleRank(this);
        return currentRank >= 0 && targetRank >= 0 && targetRank < currentRank;
    }

    private static int lifecycleRank(ShipmentUnitStatus status) {
        return switch (status) {
            case CREATED -> 0;
            case ASSIGNED -> 1;
            case PICKING_UP -> 2;
            case PICKED_UP -> 3;
            case IN_TRANSIT -> 4;
            case DELIVERED -> 5;
            default -> -1;
        };
    }
}
