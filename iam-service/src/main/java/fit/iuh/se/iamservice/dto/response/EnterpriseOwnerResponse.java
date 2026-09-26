package fit.iuh.se.iamservice.dto.response;

import lombok.NonNull;
import lombok.Value;

import java.util.UUID;

/**
 * Authoritative enterprise ownership used to validate an order's wallet recipient.
 * The user ID is the IAM wallet key, not the ID of the caller creating the order.
 */
@Value
public class EnterpriseOwnerResponse {
    @NonNull
    UUID enterpriseId;

    @NonNull
    UUID userId;

    /** Trạng thái KYC - order-service chỉ cho tạo đơn khi APPROVED. */
    String verifyStatus;
}
