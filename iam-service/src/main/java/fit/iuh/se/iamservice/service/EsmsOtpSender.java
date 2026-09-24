package fit.iuh.se.iamservice.service;

import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

import java.util.Map;

/**
 * Gui OTP bang SMS brandname qua eSMS.vn (tin CSKH, SmsType=2). Brandname va
 * mau noi dung (app.sms.esms.content-template) phai duoc dang ky/duyet truoc
 * voi nha mang, noi dung gui di phai khop mau tung ky tu, neu khong eSMS tra
 * CodeResult 146.
 */
@Slf4j
@Service
@ConditionalOnProperty(name = "app.sms.provider", havingValue = "esms")
public class EsmsOtpSender implements SmsOtpSender {

    private static final String DEFAULT_CONTENT_TEMPLATE =
            "{otp} la ma xac thuc Vector cua ban. Ma co hieu luc trong 10 phut.";
    private static final String SEND_URL = "https://rest.esms.vn/MainService.svc/json/SendMultipleMessage_V4_post_json/";

    private final String apiKey;
    private final String secretKey;
    private final String brandname;
    private final String contentTemplate;
    private final boolean sandbox;
    private final RestClient restClient;

    public EsmsOtpSender(
            @Value("${app.sms.esms.api-key}") String apiKey,
            @Value("${app.sms.esms.secret-key}") String secretKey,
            @Value("${app.sms.esms.brandname}") String brandname,
            @Value("${app.sms.esms.content-template:}") String contentTemplate,
            @Value("${app.sms.esms.sandbox:false}") boolean sandbox) {
        this.apiKey = apiKey;
        this.secretKey = secretKey;
        this.brandname = brandname;
        // docker-compose truyen ESMS_OTP_TEMPLATE rong khi .env khong dat -> dung mau mac dinh.
        this.contentTemplate = contentTemplate == null || contentTemplate.isBlank()
                ? DEFAULT_CONTENT_TEMPLATE : contentTemplate;
        this.sandbox = sandbox;
        this.restClient = RestClient.create();
    }

    @Override
    public void sendOtp(String phoneNumber, String otp) {
        String content = contentTemplate.replace("{otp}", otp);

        @SuppressWarnings("unchecked")
        Map<String, Object> response = restClient.post()
                .uri(SEND_URL)
                .body(Map.of(
                        "ApiKey", apiKey,
                        "SecretKey", secretKey,
                        "Phone", phoneNumber,
                        "Content", content,
                        "Brandname", brandname,
                        "SmsType", "2",
                        // Mau co dau thi phai gui Unicode (dat hon, 70 ky tu/tin thay vi 160).
                        "IsUnicode", content.chars().allMatch(c -> c < 128) ? "0" : "1",
                        "Sandbox", sandbox ? "1" : "0"
                ))
                .retrieve()
                .body(Map.class);

        // eSMS luon tra HTTP 200, loi nam o CodeResult (100 = da nhan tin).
        Object code = response == null ? null : response.get("CodeResult");
        if (!"100".equals(String.valueOf(code))) {
            throw new IllegalStateException("eSMS rejected OTP SMS: CodeResult=" + code
                    + ", ErrorMessage=" + (response == null ? null : response.get("ErrorMessage")));
        }
        log.info("OTP SMS accepted by eSMS (SMSID={}, sandbox={})", response.get("SMSID"), sandbox);
    }
}
