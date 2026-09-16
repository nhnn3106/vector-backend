package fit.iuh.se.iamservice.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/** Fields Gemini extracts from a Vietnamese driver's license (GPLX) photo. */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DriverLicenseFields {
    private String fullName;
    private String dateOfBirth;
    private String licenseNumber;
    private String licenseClass;
    private String issueDate;
    private String expiryDate;
}
