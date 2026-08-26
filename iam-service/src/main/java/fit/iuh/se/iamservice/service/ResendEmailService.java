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
        restClient.post()
                .uri("https://api.resend.com/emails")
                .header("Authorization", "Bearer " + apiKey)
                .header("User-Agent", "vector-iam-service")
                .body(Map.of(
                        "from", fromEmail,
                        "to", toEmail,
                        "subject", "Your Vector password reset code",
                        "html", "<p>Your password reset code is <strong>" + otp
                                + "</strong>.</p><p>It expires in 10 minutes. If you did not request this, you can ignore this email.</p>"
                ))
                .retrieve()
                .toBodilessEntity();

        log.info("Password reset email accepted by delivery provider");
    }
}
