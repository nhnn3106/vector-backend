package fit.iuh.se.iamservice.service;

import jakarta.annotation.PostConstruct;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Service;

/**
 * Mac dinh cho dev: khong gui gi ca, chi in ma ra log de test luong xac minh
 * SDT khi chua co tai khoan SMS. KHONG dung o moi truong that - ai doc
 * duoc log la doc duoc ma OTP.
 */
@Slf4j
@Service
@ConditionalOnProperty(name = "app.sms.provider", havingValue = "log", matchIfMissing = true)
public class LogSmsOtpSender implements SmsOtpSender {

    @PostConstruct
    void warnAboutDevOnlyProvider() {
        log.warn("app.sms.provider=log: OTP SMS will NOT be delivered, codes are written to the log (dev only)");
    }

    @Override
    public void sendOtp(String phoneNumber, String otp) {
        log.warn("[DEV SMS] OTP for {}: {}", phoneNumber, otp);
    }
}
