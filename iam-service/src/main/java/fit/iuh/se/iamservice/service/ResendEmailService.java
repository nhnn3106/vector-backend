package fit.iuh.se.iamservice.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

import java.util.Map;

import lombok.extern.slf4j.Slf4j;

@Slf4j
@Service
public class ResendEmailService {

    private final String apiKey;
    private final String fromEmail;
    private final RestClient restClient;

    public ResendEmailService(
            @Value("${app.resend.api-key}") String apiKey,
            @Value("${app.resend.from-email}") String fromEmail) {
        this.apiKey = apiKey;
        this.fromEmail = fromEmail;
        this.restClient = RestClient.create();
    }

    public void sendOtpEmail(String toEmail, String otp) {
        sendOtpEmail(toEmail, otp, "Your Vector password reset code",
                "<p>Your password reset code is <strong>" + otp
                        + "</strong>.</p><p>It expires in 10 minutes. If you did not request this, you can ignore this email.</p>");
    }

    public void sendOtpEmail(String toEmail, String otp, String subject, String htmlBody) {
        restClient.post()
                .uri("https://api.resend.com/emails")
                .header("Authorization", "Bearer " + apiKey)
                .header("User-Agent", "vector-iam-service")
                .body(Map.of(
                        "from", fromEmail,
                        "to", toEmail,
                        "subject", subject,
                        "html", htmlBody
                ))
                .retrieve()
                .toBodilessEntity();

        log.info("OTP email accepted by delivery provider");
    }
}
