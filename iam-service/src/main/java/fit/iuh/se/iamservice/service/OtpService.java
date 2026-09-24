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
    private static final String OTP_ATTEMPTS_PREFIX = "OTP_ATTEMPTS_";
    private static final String OTP_COOLDOWN_PREFIX = "OTP_COOLDOWN_";
    private static final String OTP_DAILY_PREFIX = "OTP_DAILY_";
    private static final String PHONE_REG_TOKEN_PREFIX = "PHONE_REG_TOKEN_";

    public OtpService(StringRedisTemplate redisTemplate) {
        this.redisTemplate = redisTemplate;
    }

    public String generateOtp(String target, int expireMinutes) {
        // Generate a 6-digit OTP
        String otp = String.format("%06d", SECURE_RANDOM.nextInt(1_000_000));
        
        // Save to Redis
        redisTemplate.opsForValue().set(OTP_PREFIX + target, otp, expireMinutes, TimeUnit.MINUTES);
        redisTemplate.delete(OTP_ATTEMPTS_PREFIX + target);
        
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

    /**
     * Giu cho khoang cho giua 2 lan gui ma cho cung target (moi tin SMS deu
     * ton tien). Tra false neu van dang trong khoang cho.
     */
    public boolean tryStartResendCooldown(String target, int seconds) {
        Boolean acquired = redisTemplate.opsForValue()
                .setIfAbsent(OTP_COOLDOWN_PREFIX + target, "1", seconds, TimeUnit.SECONDS);
        return Boolean.TRUE.equals(acquired);
    }

    /**
     * Dem so lan gui ma cho target trong 24h. Tra false khi da vuot maxPerDay -
     * chan viec spam SMS (ton tien) vao mot so, ke ca khi da doi het cooldown.
     */
    public boolean tryConsumeDailySendQuota(String target, int maxPerDay) {
        Long count = redisTemplate.opsForValue().increment(OTP_DAILY_PREFIX + target);
        if (count != null && count == 1) {
            redisTemplate.expire(OTP_DAILY_PREFIX + target, 24, TimeUnit.HOURS);
        }
        return count != null && count <= maxPerDay;
    }

    public void releaseDailySendQuota(String target) {
        redisTemplate.opsForValue().decrement(OTP_DAILY_PREFIX + target);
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

    public void clearResendCooldown(String target) {
        redisTemplate.delete(OTP_COOLDOWN_PREFIX + target);
    }

    public void deleteOtp(String target) {
        redisTemplate.delete(java.util.List.of(OTP_PREFIX + target, OTP_ATTEMPTS_PREFIX + target));
    }

    /**
     * Nhu validateOtp nhung gioi han so lan nhap sai: den maxAttempts thi huy
     * ma, buoc xin ma moi (chan do 6 chu so trong thoi gian ma con han).
     */
    public boolean validateOtpWithAttemptLimit(String target, String otp, int maxAttempts) {
        String savedOtp = redisTemplate.opsForValue().get(OTP_PREFIX + target);
        if (savedOtp == null) {
            return false;
        }
        if (savedOtp.equals(otp)) {
            deleteOtp(target);
            return true;
        }
        Long attempts = redisTemplate.opsForValue().increment(OTP_ATTEMPTS_PREFIX + target);
        if (attempts != null && attempts == 1) {
            Long ttl = redisTemplate.getExpire(OTP_PREFIX + target, TimeUnit.SECONDS);
            redisTemplate.expire(OTP_ATTEMPTS_PREFIX + target, ttl != null && ttl > 0 ? ttl : 600, TimeUnit.SECONDS);
        }
        if (attempts != null && attempts >= maxAttempts) {
            deleteOtp(target);
        }
        return false;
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
