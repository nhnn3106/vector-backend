package fit.iuh.se.iamservice.service;

/**
 * Kenh gui ma OTP toi so dien thoai. Chon nha cung cap bang
 * app.sms.provider (log | esms) - xem cac implementation.
 * Implementation phai nem RuntimeException khi nha cung cap tu choi,
 * de noi goi xoa ma va bao loi cho nguoi dung.
 */
public interface SmsOtpSender {
    void sendOtp(String phoneNumber, String otp);
}
