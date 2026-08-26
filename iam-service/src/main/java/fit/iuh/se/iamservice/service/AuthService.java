package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.dto.request.*;
import fit.iuh.se.iamservice.dto.response.AuthResponse;

public interface AuthService {
    AuthResponse login(LoginRequest request);
    AuthResponse forgotPassword(ForgotPasswordRequest request);
    AuthResponse resetPassword(ResetPasswordRequest request);
    AuthResponse register(RegisterRequest request);
    AuthResponse registerDriver(DriverRegisterRequest request);
    AuthResponse registerEnterprise(EnterpriseRegisterRequest request);
    AuthResponse logout(LogoutRequest request);
    AuthResponse refresh(RefreshRequest request);
    AuthResponse socialLogin(SocialLoginRequest request);
    AuthResponse checkExists(CheckExistsRequest request);
    AuthResponse getMe(java.util.UUID userId);
}
