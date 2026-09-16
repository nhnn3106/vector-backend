package fit.iuh.se.iamservice.dto.request;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class ConfirmPhoneChangeRequest {

    @NotBlank(message = "New phone number is required")
    @Pattern(regexp = "^\\+?\\d{9,15}$", message = "Invalid phone number format")
    private String newPhoneNumber;

    @NotBlank(message = "OTP code is required")
    @Pattern(regexp = "^\\d{6}$", message = "OTP code must be 6 digits")
    private String otp;
}
