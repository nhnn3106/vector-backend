package fit.iuh.se.iamservice.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

@Service
public class ResendEmailService {

    private final String apiKey;

    public ResendEmailService(@Value("${app.resend.api-key}") String apiKey) {
        this.apiKey = apiKey;
    }

    public void sendOtpEmail(String toEmail, String otp) {
        // Implement Resend API Call here
        // curl -X POST https://api.resend.com/emails ...
        
        System.out.println("=========================================");
        System.out.println("RESEND EMAIL: Sending OTP to " + toEmail);
        System.out.println("OTP Code: " + otp);
        System.out.println("=========================================");
    }
}
