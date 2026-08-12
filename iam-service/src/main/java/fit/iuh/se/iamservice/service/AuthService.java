package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.dto.request.*;
import fit.iuh.se.iamservice.dto.response.AuthResponse;

public interface AuthService {
    AuthResponse login(LoginRequest request);
    AuthResponse register(RegisterRequest request);
    AuthResponse registerEnterprise(EnterpriseRegisterRequest request);
    AuthResponse logout(LogoutRequest request);
    AuthResponse refresh(RefreshRequest request);
    AuthResponse socialLogin(SocialLoginRequest request);
    AuthResponse checkExists(CheckExistsRequest request);
    AuthResponse setRole(RoleSelectionRequest request, java.util.UUID userId);
    AuthResponse getMe(java.util.UUID userId);
}
