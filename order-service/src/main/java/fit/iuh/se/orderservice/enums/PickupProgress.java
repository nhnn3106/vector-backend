package fit.iuh.se.orderservice.enums;

/**
 * Authoritative pickup-stop progress used to distinguish cancellation stages.
 * UNKNOWN is retained for legacy rows whose former PICKING_UP state cannot
 * prove whether the driver was en route or had already arrived.
 */
public enum PickupProgress {
    UNKNOWN,
    NOT_STARTED,
    EN_ROUTE,
    ARRIVED,
    COMPLETED
}
