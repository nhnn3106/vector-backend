package fit.iuh.se.orderservice.enums;

/** Delay attribution is intentionally separate from cancellation fault. */
public enum DelayFaultParty {
    NONE,
    DRIVER,
    CUSTOMER,
    MERCHANT,
    SYSTEM,
    EXTERNAL,
    UNDETERMINED
}
