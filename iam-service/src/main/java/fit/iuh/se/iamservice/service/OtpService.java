package fit.iuh.se.iamservice.service;

import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.security.SecureRandom;
import java.util.concurrent.TimeUnit;

@Service
public class OtpService {

    private final StringRedisTemplate redisTemplate;
    private static final String OTP_PREFIX = "OTP_";
    private static final SecureRandom SECURE_RANDOM = new SecureRandom();
    private static final String REGISTER_TOKEN_PREFIX = "REG_TOKEN_";
    private static final String PASSWORD_RESET_OTP_PREFIX = "PASSWORD_RESET_";
    private static final String PHONE_REG_TOKEN_PREFIX = "PHONE_REG_TOKEN_";

    public OtpService(StringRedisTemplate redisTemplate) {
        this.redisTemplate = redisTemplate;
    }

    public String generateOtp(String target, int expireMinutes) {
        // Generate a 6-digit OTP
        String otp = String.format("%06d", SECURE_RANDOM.nextInt(1_000_000));
        
        // Save to Redis
        redisTemplate.opsForValue().set(OTP_PREFIX + target, otp, expireMinutes, TimeUnit.MINUTES);
        
        return otp;
    }

    public boolean validateOtp(String target, String otp) {
        String savedOtp = redisTemplate.opsForValue().get(OTP_PREFIX + target);
        
        if (savedOtp != null && savedOtp.equals(otp)) {
            // Remove OTP after successful validation
            redisTemplate.delete(OTP_PREFIX + target);
            return true;
        }
        return false;
    }

    public void savePhoneRegistrationToken(String token, String phoneNumber, int expireMinutes) {
        redisTemplate.opsForValue().set(PHONE_REG_TOKEN_PREFIX + token, phoneNumber, expireMinutes, TimeUnit.MINUTES);
    }

    public String getPhoneFromRegistrationToken(String token) {
        return redisTemplate.opsForValue().get(PHONE_REG_TOKEN_PREFIX + token);
    }

    public void deletePhoneRegistrationToken(String token) {
        redisTemplate.delete(PHONE_REG_TOKEN_PREFIX + token);
    }

    public String generatePasswordResetOtp(java.util.UUID userId, int expireMinutes) {
        return generateOtp(PASSWORD_RESET_OTP_PREFIX + userId, expireMinutes);
    }

    public boolean validatePasswordResetOtp(java.util.UUID userId, String otp) {
        return validateOtp(PASSWORD_RESET_OTP_PREFIX + userId, otp);
    }

    public void deletePasswordResetOtp(java.util.UUID userId) {
        redisTemplate.delete(OTP_PREFIX + PASSWORD_RESET_OTP_PREFIX + userId);
    }

    public void saveRegisterToken(String email, String token, int expireMinutes) {
        redisTemplate.opsForValue().set(REGISTER_TOKEN_PREFIX + token, email, expireMinutes, TimeUnit.MINUTES);
    }

    public String getEmailFromRegisterToken(String token) {
        return redisTemplate.opsForValue().get(REGISTER_TOKEN_PREFIX + token);
    }

    public void deleteRegisterToken(String token) {
        redisTemplate.delete(REGISTER_TOKEN_PREFIX + token);
    }
}
