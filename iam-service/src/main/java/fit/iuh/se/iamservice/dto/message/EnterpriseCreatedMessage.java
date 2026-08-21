package fit.iuh.se.iamservice.dto.message;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.Instant;
import java.util.UUID;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class EnterpriseCreatedMessage {
    private UUID enterpriseId;
    private UUID userId;
    private String email;
    private String phoneNumber;
    private String companyLegalName;
    private String taxCode;
    private String streetAddress;
    private Double longitude;
    private Double latitude;
    private Instant createdAt;
}
