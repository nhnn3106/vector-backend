package fit.iuh.se.iamservice.dto.request;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class ForgotPasswordRequest {

    @NotBlank(message = "Username (Phone/Email) is required")
    @Size(max = 100, message = "Username must not exceed 100 characters")
    private String username;
}
