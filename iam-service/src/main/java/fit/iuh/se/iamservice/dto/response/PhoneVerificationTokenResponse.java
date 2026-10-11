package fit.iuh.se.iamservice.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/** Bang chung SDT da xac minh OTP, dung mot lan khi goi register-driver. */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class PhoneVerificationTokenResponse {
    private String phoneVerificationToken;
    private long expiresInSeconds;
}
