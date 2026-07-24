package fit.iuh.se.iamservice.service;

import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.util.Random;
import java.util.concurrent.TimeUnit;

@Service
public class OtpService {

    private final StringRedisTemplate redisTemplate;
    private static final String OTP_PREFIX = "OTP_";
    private static final String REGISTER_TOKEN_PREFIX = "REG_TOKEN_";

    public OtpService(StringRedisTemplate redisTemplate) {
        this.redisTemplate = redisTemplate;
    }

    public String generateOtp(String target, int expireMinutes) {
        // Generate a 6-digit OTP
        String otp = String.format("%06d", new Random().nextInt(999999));
        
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
