package fit.iuh.se.iamservice.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
@AllArgsConstructor
@Builder
public class AuthResponse {
    private int status;
    private String message;
    private Object data; // Could be TokenResponse, or a Register-Token string
}
