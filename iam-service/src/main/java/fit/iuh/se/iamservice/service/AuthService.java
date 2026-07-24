package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.dto.request.*;
import fit.iuh.se.iamservice.dto.response.AuthResponse;

public interface AuthService {
    AuthResponse login(LoginRequest request);
    AuthResponse registerByPhone(PhoneRegisterRequest request);
    AuthResponse verifyPhoneOtpAndRegister(OtpVerifyRequest request);
    AuthResponse registerByEmail(EmailRegisterRequest request);
    AuthResponse verifyEmailOtp(OtpVerifyRequest request);
    AuthResponse socialLogin(SocialLoginRequest request);
}
