package fit.iuh.se.iamservice.dto.response;

import fit.iuh.se.iamservice.enums.LoginType;
import fit.iuh.se.iamservice.enums.UserStatus;
import fit.iuh.se.iamservice.enums.DriverStatus;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.Set;
import java.util.UUID;

@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class UserResponse {
    private UUID id;
    private String phoneNumber;
    private String email;
    private String displayName;
    private String avatarUrl;
    private boolean isPhoneVerified;
    private boolean isEmailVerified;
    private boolean isRoleSelected;
    private UserStatus status;
    private LoginType loginType;
    private DriverStatus driverStatus;
    private DriverProfileResponse driverProfile;
    private EnterpriseProfileResponse enterpriseProfile;
    private Set<String> roles;
}
