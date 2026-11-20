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
    COMPLETED;

    /**
     * Thứ hạng = thứ tự khai báo. KHÔNG đổi thứ tự các hằng: logic không-lùi
     * trạng thái lấy hàng dựa vào đây (UNKNOWN &lt; NOT_STARTED &lt; ... &lt; COMPLETED).
     */
    public int rank() {
        return ordinal();
    }

    public boolean isAfter(PickupProgress other) {
        return rank() > other.rank();
    }
}
