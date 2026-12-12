package fit.iuh.se.orderservice.enums;

public enum OrderStatus {
    PAYMENT_PENDING, CREATED, PARTIALLY_ASSIGNED, ASSIGNED, PICKING_UP, PARTIALLY_PICKED_UP,
    PICKED_UP, PARTIALLY_IN_TRANSIT, IN_TRANSIT, PARTIALLY_DELIVERED,
    DELIVERED, DELAYED, RETURNING, RETURNED, CANCELED,
    /** Mọi kiện đều mất (hoặc mất + huỷ), không kiện nào tới người nhận. */
    LOST;

    public boolean isTerminal() {
        return this == DELIVERED || this == RETURNED || this == CANCELED || this == LOST;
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
            case PAYMENT_PENDING -> 0;
            case CREATED -> 1;
            case PARTIALLY_ASSIGNED, ASSIGNED -> 2;
            case PICKING_UP -> 3;
            case PARTIALLY_PICKED_UP, PICKED_UP -> 4;
            case PARTIALLY_IN_TRANSIT, IN_TRANSIT -> 5;
            case PARTIALLY_DELIVERED, DELIVERED -> 6;
            default -> -1;
        };
    }

    /** Câu thông báo cho doanh nghiệp khi đơn đổi sang trạng thái này. */
    public String customerMessage() {
        return switch (this) {
            case PICKED_UP -> "Đơn hàng đã được lấy thành công.";
            case IN_TRANSIT -> "Đơn hàng đang trên đường giao.";
            case DELIVERED -> "Đơn hàng đã giao thành công.";
            case PARTIALLY_DELIVERED -> "Một phần đơn hàng đã được giao thành công.";
            case DELAYED -> "Đơn hàng đang bị trễ.";
            case RETURNING -> "Đơn hàng đang được hoàn trả.";
            case RETURNED -> "Hàng đã được hoàn về điểm lấy.";
            case CANCELED -> "Đơn hàng đã bị huỷ.";
            case LOST -> "Kiện hàng của đơn đã bị thất lạc, hồ sơ bồi thường đang được xử lý.";
            default -> "Đơn hàng có cập nhật mới.";
        };
    }
}
