package fit.iuh.se.iamservice.dto.request;

import jakarta.validation.constraints.NotBlank;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class SimulatorTokenRequest {
    @NotBlank(message = "Username is required")
    private String username;
}
