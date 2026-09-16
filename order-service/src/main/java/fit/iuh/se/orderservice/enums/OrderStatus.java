package fit.iuh.se.orderservice.enums;

public enum OrderStatus {
    CREATED, PARTIALLY_ASSIGNED, ASSIGNED, PICKING_UP, PARTIALLY_PICKED_UP,
    PICKED_UP, PARTIALLY_IN_TRANSIT, IN_TRANSIT, PARTIALLY_DELIVERED,
    DELIVERED, DELAYED, RETURNING, RETURNED, CANCELED;

    public boolean isTerminal() {
        return this == DELIVERED || this == RETURNED || this == CANCELED;
    }

    /**
     * Assignment and stop updates use separate RabbitMQ queues. A later
     * operational state must never be overwritten by an older event.
     */
    public boolean isLifecycleRegressionFrom(OrderStatus currentStatus) {
        int currentRank = lifecycleRank(currentStatus);
        int targetRank = lifecycleRank(this);
        return currentRank >= 0 && targetRank >= 0 && targetRank < currentRank;
    }

    private static int lifecycleRank(OrderStatus status) {
        return switch (status) {
            case CREATED -> 0;
            case PARTIALLY_ASSIGNED, ASSIGNED -> 1;
            case PICKING_UP -> 2;
            case PARTIALLY_PICKED_UP, PICKED_UP -> 3;
            case PARTIALLY_IN_TRANSIT, IN_TRANSIT -> 4;
            case PARTIALLY_DELIVERED, DELIVERED -> 5;
            default -> -1;
        };
    }
}
