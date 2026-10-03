package fit.iuh.se.orderservice.enums;

public final class OrderPaymentStatuses {
    public static final String UNPAID = "UNPAID";
    public static final String PENDING = "PENDING";
    public static final String HELD = "HELD";
    public static final String PAID = "PAID";
    public static final String REFUNDED = "REFUNDED";

    private OrderPaymentStatuses() { }
}
