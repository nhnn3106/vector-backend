package fit.iuh.se.orderservice.service.promotion;

import java.util.UUID;

/** Một đơn của doanh nghiệp vừa chuyển DELIVERED lần đầu — có thể chạm mốc của chương trình khuyến mãi. */
public record EnterpriseOrderDeliveredEvent(UUID orderId, UUID enterpriseId, UUID ownerUserId) {
}
