package fit.iuh.se.iamservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.UUID;

@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class EnterpriseVerifiedEvent {
    private UUID userId;
    private UUID enterpriseId;
    private String role;
    private String verifyStatus;
    private String companyLegalName;
    private String phoneNumber;
    private String streetAddress;
    private Double latitude;
    private Double longitude;
}
