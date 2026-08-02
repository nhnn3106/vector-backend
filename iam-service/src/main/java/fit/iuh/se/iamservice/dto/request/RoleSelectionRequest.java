package fit.iuh.se.iamservice.dto.request;

import jakarta.validation.constraints.NotBlank;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class RoleSelectionRequest {
    @NotBlank(message = "Role is required")
    private String role;
}
