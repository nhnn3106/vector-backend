package fit.iuh.se.iamservice.service;

import jakarta.mail.internet.InternetAddress;
import jakarta.mail.internet.MimeMessage;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.MimeMessageHelper;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;
import org.springframework.web.util.HtmlUtils;

import java.nio.charset.StandardCharsets;

/**
 * Email thông báo hàng loạt (vd. đổi bảng giá) qua Gmail SMTP với mật khẩu ứng dụng.
 *
 * OTP vẫn đi qua Resend ({@link ResendEmailService}); hộp thư Gmail chỉ dành cho
 * thông báo nên hạn mức gửi trong ngày (~500) không tranh với OTP. Thiếu
 * MAIL_USERNAME / MAIL_APP_PASSWORD thì {@link #isConfigured()} = false và bên gọi
 * chỉ ghi log, không gửi.
 */
@Slf4j
@Service
public class SmtpEmailService {

    private static final int MAX_ATTEMPTS = 3;

    private final ObjectProvider<JavaMailSender> mailSender;
    private final String username;
    private final String password;
    private final String fromName;

    public SmtpEmailService(
            ObjectProvider<JavaMailSender> mailSender,
            @Value("${spring.mail.username:}") String username,
            @Value("${spring.mail.password:}") String password,
            @Value("${app.mail.from-name:Vector Logistics}") String fromName) {
        this.mailSender = mailSender;
        this.username = username;
        this.password = password;
        this.fromName = fromName;
    }

    public boolean isConfigured() {
        return StringUtils.hasText(username) && StringUtils.hasText(password) && mailSender.getIfAvailable() != null;
    }

    /**
     * Gửi một email; lỗi tạm thời thì thử lại tối đa 3 lần (chờ 2s, 4s).
     *
     * @param detail nội dung nhiều dòng (văn bản thuần) — được escape và giữ xuống dòng.
     */
    public void sendNotification(String toEmail, String subject, String summary, String detail) throws Exception {
        JavaMailSender sender = mailSender.getIfAvailable();
        if (sender == null || !isConfigured()) {
            throw new IllegalStateException("Chưa cấu hình MAIL_USERNAME / MAIL_APP_PASSWORD.");
        }
        Exception last = null;
        for (int attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            try {
                MimeMessage message = sender.createMimeMessage();
                MimeMessageHelper helper = new MimeMessageHelper(message, true, StandardCharsets.UTF_8.name());
                helper.setFrom(new InternetAddress(username, fromName, StandardCharsets.UTF_8.name()));
                helper.setTo(toEmail);
                helper.setSubject(subject);
                String text = StringUtils.hasText(detail) ? detail : summary;
                helper.setText(text, html(subject, summary, detail));
                sender.send(message);
                return;
            } catch (Exception error) {
                last = error;
                log.warn("Gửi email tới {} lỗi (lần {}/{}): {}", toEmail, attempt, MAX_ATTEMPTS, error.getMessage());
                if (attempt < MAX_ATTEMPTS) {
                    Thread.sleep(2000L * attempt);
                }
            }
        }
        throw last;
    }

    private static String html(String subject, String summary, String detail) {
        String body = StringUtils.hasText(detail) ? detail : summary;
        String escaped = HtmlUtils.htmlEscape(body == null ? "" : body).replace("\n", "<br>");
        return """
                <div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;color:#1e293b">
                  <h2 style="color:#2563eb;margin:0 0 16px">%s</h2>
                  <div style="font-size:14px;line-height:1.6">%s</div>
                  <p style="font-size:12px;color:#64748b;margin-top:24px">
                    Email tự động từ Vector Logistics. Thông báo này cũng có trong mục Thông báo trên ứng dụng.
                  </p>
                </div>
                """.formatted(HtmlUtils.htmlEscape(subject), escaped);
    }
}
