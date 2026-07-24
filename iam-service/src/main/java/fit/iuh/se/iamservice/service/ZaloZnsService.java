package fit.iuh.se.iamservice.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

@Service
public class ZaloZnsService {

    private final String accessToken;
    private final String templateId;

    public ZaloZnsService(
            @Value("${app.zalo.access-token}") String accessToken,
            @Value("${app.zalo.template-id}") String templateId) {
        this.accessToken = accessToken;
        this.templateId = templateId;
    }

    public void sendOtpSms(String phoneNumber, String otp) {
        // Implement Zalo ZNS API Call here using RestTemplate or WebClient
        // Endpoint: https://business.openapi.zalo.me/message/template
        
        System.out.println("=========================================");
        System.out.println("ZALO ZNS: Sending OTP to " + phoneNumber);
        System.out.println("OTP Code: " + otp);
        System.out.println("=========================================");
    }
}
