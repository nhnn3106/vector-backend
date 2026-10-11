package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.dto.request.*;
import fit.iuh.se.iamservice.dto.response.AuthResponse;

public interface AuthService {
    AuthResponse login(LoginRequest request);
    AuthResponse forgotPassword(ForgotPasswordRequest request);
    AuthResponse resetPassword(ResetPasswordRequest request);
    AuthResponse register(RegisterRequest request);
    AuthResponse registerDriver(DriverRegisterRequest request);
    AuthResponse checkRegistrationPhone(RegisterPhoneCheckRequest request);
    AuthResponse verifyRegistrationPhone(FirebasePhoneTokenRequest request);
    AuthResponse registerEnterprise(EnterpriseRegisterRequest request);
    AuthResponse logout(LogoutRequest request);
    AuthResponse refresh(RefreshRequest request);
    AuthResponse socialLogin(SocialLoginRequest request);
    AuthResponse checkExists(CheckExistsRequest request);
    AuthResponse getMe(java.util.UUID userId);
    AuthResponse issueSimulatorToken(SimulatorTokenRequest request);

    AuthResponse updateProfile(java.util.UUID userId, UpdateProfileRequest request);
    AuthResponse changePassword(java.util.UUID userId, ChangePasswordRequest request);
    AuthResponse requestEmailChange(java.util.UUID userId, RequestEmailChangeRequest request);
    AuthResponse confirmEmailChange(java.util.UUID userId, ConfirmEmailChangeRequest request);
    AuthResponse requestPhoneChange(java.util.UUID userId, RequestPhoneChangeRequest request);
    AuthResponse confirmPhoneChange(java.util.UUID userId, FirebasePhoneTokenRequest request);
    AuthResponse confirmPhoneVerification(java.util.UUID userId, FirebasePhoneTokenRequest request);
    AuthResponse resubmitEnterprise(java.util.UUID userId, EnterpriseResubmitRequest request);
    AuthResponse updateEnterpriseAddress(java.util.UUID userId, UpdateEnterpriseAddressRequest request);

    /**
     * Đăng xuất cứng mọi thiết bị của user (cùng cơ chế single-session: xoá
     * session + đánh dấu revoked:sid:* trong Redis + phát session:revoked). Admin
     * khoá tài khoản dùng hàm này để đá người dùng ra ngay lập tức.
     */
    void revokeAllSessions(java.util.UUID userId);
}
