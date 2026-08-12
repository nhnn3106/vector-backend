package fit.iuh.se.iamservice.dto.request;

import jakarta.validation.constraints.NotBlank;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class SocialLoginRequest {
    @NotBlank(message = "Social token is required")
    private String token;
    
    @NotBlank(message = "Provider is required (e.g., GOOGLE, FACEBOOK)")
    private String provider;
    
    private String phoneNumber;
}
