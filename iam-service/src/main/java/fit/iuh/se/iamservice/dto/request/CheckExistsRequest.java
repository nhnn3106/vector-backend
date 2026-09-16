package fit.iuh.se.iamservice.dto.request;

import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.Pattern;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class CheckExistsRequest {
    @Pattern(regexp = "^(0|\\+84)[3|5|7|8|9][0-9]{8}$", message = "Phone number is not valid")
    private String phoneNumber;

    @Email(message = "Email is not valid")
    private String email;

    @Pattern(regexp = "^[0-9]{9,12}$", message = "National ID is not valid")
    private String nationalId;
}
