package fit.iuh.se.orderservice.dto.response;

import lombok.Data;

import java.util.UUID;

/** Response contract returned by IAM's authenticated enterprise ownership API. */
@Data
public class EnterpriseOwnerResponse {
    private UUID enterpriseId;
    private UUID userId;
    /** Trạng thái KYC của doanh nghiệp (PENDING/APPROVED/REJECTED). */
    private String verifyStatus;
}
