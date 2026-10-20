package fit.iuh.se.orderservice.enums;

public enum CancellationInitiatorType {
    CUSTOMER,
    MERCHANT,
    DRIVER,
    /** Vai trò DISPATCHER đã gỡ; giữ lại để đọc các bản ghi huỷ cũ. */
    DISPATCHER,
    SUPER_ADMIN,
    SYSTEM
}
