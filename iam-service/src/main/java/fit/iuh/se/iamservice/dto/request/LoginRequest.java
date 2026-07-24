package fit.iuh.se.iamservice.dto.request;

import jakarta.validation.constraints.NotBlank;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class LoginRequest {
    @NotBlank(message = "Username (Phone/Email) is required")
    private String username;

    @NotBlank(message = "Password is required")
    private String password;
}
