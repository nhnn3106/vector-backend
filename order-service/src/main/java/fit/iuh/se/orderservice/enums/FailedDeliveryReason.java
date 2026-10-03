package fit.iuh.se.orderservice.enums;

public enum FailedDeliveryReason {
    RECIPIENT_UNAVAILABLE,
    WRONG_ADDRESS,
    ACCESS_RESTRICTED,
    ROAD_ACCESS_BLOCKED,
    RECIPIENT_REFUSED,
    GOODS_DAMAGED,
    DRIVER_INCIDENT,
    VEHICLE_BREAKDOWN,
    SYSTEM_FAILURE,
    ROUTING_FAILURE,
    OTHER,
    UNDETERMINED;

    public boolean consumesBusinessAttempt() {
        return switch (this) {
            case DRIVER_INCIDENT, VEHICLE_BREAKDOWN, SYSTEM_FAILURE, ROUTING_FAILURE -> false;
            default -> true;
        };
    }
}
