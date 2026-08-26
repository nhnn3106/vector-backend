package fit.iuh.se.iamservice.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

import java.util.Map;

import lombok.extern.slf4j.Slf4j;

@Slf4j
@Service
public class ZaloZnsService {

    private final String accessToken;
    private final String templateId;
    private final RestClient restClient;

    public ZaloZnsService(
            @Value("${app.zalo.access-token}") String accessToken,
            @Value("${app.zalo.template-id}") String templateId) {
        this.accessToken = accessToken;
        this.templateId = templateId;
        this.restClient = RestClient.create();
    }

    public void sendOtpSms(String phoneNumber, String otp) {
        restClient.post()
                .uri("https://business.openapi.zalo.me/message/template")
                .header("access_token", accessToken)
                .body(Map.of(
                        "phone", phoneNumber,
                        "template_id", templateId,
                        "template_data", Map.of("otp", otp)
                ))
                .retrieve()
                .toBodilessEntity();

        log.info("Password reset ZNS message accepted by delivery provider");
    }
}
