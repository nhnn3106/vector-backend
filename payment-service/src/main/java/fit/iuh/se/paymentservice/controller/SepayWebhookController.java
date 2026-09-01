package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.SepayWebhookPayload;
import fit.iuh.se.paymentservice.service.WalletService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.math.BigDecimal;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@RestController
@RequestMapping({"/api/v1/payments", "/api/v1/sepay"})
@RequiredArgsConstructor
@Slf4j
public class SepayWebhookController {

    private final WalletService walletService;
    private final StringRedisTemplate stringRedisTemplate;

    @Value("${sepay.webhook.api-key}")
    private String sepayApiKey;

    private static final Pattern STRICT_COD_PATTERN = Pattern.compile(
            "^.*VEC\\s+COD\\s+([A-Z0-9_-]+).*$",
            Pattern.CASE_INSENSITIVE
    );

    private static final Pattern LEGACY_COD_PATTERN = Pattern.compile(
            "^.*COD\\s+([A-Z0-9_-]+).*$",
            Pattern.CASE_INSENSITIVE
    );

    private static final Pattern NAP_PATTERN = Pattern.compile(
            "^.*(?:VEC\\s+)?NAP\\s+([A-Z0-9_-]+).*$",
            Pattern.CASE_INSENSITIVE
    );

    private static final Pattern KYQUY_PATTERN = Pattern.compile(
            "^.*VEC\\s+KYQUY\\s+([A-Z0-9_-]+).*$",
            Pattern.CASE_INSENSITIVE
    );

    private static final Pattern GIAO_PATTERN = Pattern.compile(
            "^.*VEC\\s+GIAO\\s+([A-Z0-9_-]+).*$",
            Pattern.CASE_INSENSITIVE
    );

    @PostMapping({"/sepay-webhook", "/webhook"})
    public ResponseEntity<String> handleSepayWebhook(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @RequestHeader(value = "X-Sepay-Api-Key", required = false) String apiKeyHeader,
            @RequestBody SepayWebhookPayload payload) {

        log.info("Received Sepay Webhook: {}", payload);

        // 1. Authenticate webhook request via API Key
        // Không còn đường dự phòng "cho qua khi đang dùng key mặc định": endpoint
        // này ghi có thẳng vào ví nên bất kỳ ai biết đường dẫn đều nạp được tiền
        // cho chính mình. Nếu chưa cấu hình SEPAY_WEBHOOK_API_KEY thì từ chối hết.
        boolean isAuthorized =
                (authHeader != null && authHeader.equalsIgnoreCase("Apikey " + sepayApiKey))
                        || (apiKeyHeader != null && apiKeyHeader.equals(sepayApiKey));

        if (!isAuthorized) {
            log.warn("Unauthorized webhook attempt with invalid API Key");
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body("Invalid Webhook API Key");
        }

        // transferType = 1 is Incoming transfer
        if (payload.getTransferType() == 1) {
            String content = payload.getContent();
            BigDecimal amount = BigDecimal.valueOf(payload.getTransferAmount());

            // 1. Format check for COD Settlement: "VEC COD [SESSION_CODE_OR_DRIVER_ID]" (e.g. "VEC COD S849201")
            Matcher strictMatcher = STRICT_COD_PATTERN.matcher(content);
            if (strictMatcher.find()) {
                String code = strictMatcher.group(1).toUpperCase();
                String driverId = code;

                // Look up in Redis session cache (e.g., S849201 -> driverId)
                try {
                    String cachedDriverId = stringRedisTemplate.opsForValue().get("settlement:code:" + code);
                    if (cachedDriverId != null && !cachedDriverId.trim().isEmpty()) {
                        driverId = cachedDriverId;
                        log.info("Resolved session code {} to driverId {}", code, driverId);
                    }
                } catch (Exception e) {
                    log.warn("Redis error resolving session code {}: {}", code, e.getMessage());
                }

                walletService.processCodSettlement(
                        driverId,
                        amount,
                        payload.getId(),
                        "Nộp tiền COD (" + code + ") - " + payload.getGateway()
                );
                return ResponseEntity.ok("COD Settlement Processed");
            }

            // 2. Legacy fallback format check: "COD [SESSION_CODE_OR_DRIVER_ID]"
            Matcher legacyMatcher = LEGACY_COD_PATTERN.matcher(content);
            if (legacyMatcher.find()) {
                String code = legacyMatcher.group(1).toUpperCase();
                String driverId = code;

                try {
                    String cachedDriverId = stringRedisTemplate.opsForValue().get("settlement:code:" + code);
                    if (cachedDriverId != null && !cachedDriverId.trim().isEmpty()) {
                        driverId = cachedDriverId;
                    }
                } catch (Exception e) {
                    log.warn("Redis error resolving legacy code {}: {}", code, e.getMessage());
                }

                walletService.processCodSettlement(
                        driverId,
                        amount,
                        payload.getId(),
                        "Nộp tiền COD (Legacy " + code + ") - " + payload.getGateway()
                );
                return ResponseEntity.ok("COD Settlement Processed");
            }

            // 3. Check for delivery goods-collection format: "VEC GIAO [ORDER_CODE]"
            Matcher giaoMatcher = GIAO_PATTERN.matcher(content);
            if (giaoMatcher.find()) {
                String orderCode = giaoMatcher.group(1).toUpperCase();
                walletService.processDeliveryCollectionPayment(orderCode, amount, payload.getId());
                return ResponseEntity.ok("Delivery Collection Processed");
            }

            // 4. Check for Collateral Deposit format: "VEC KYQUY [USER_ID]"
            // Must run before the NAP check below: "VEC KYQUY x" would also
            // satisfy NAP_PATTERN's loose "(?:VEC )?NAP ..." only if it literally
            // contained "NAP", which it doesn't — kept ordered defensively anyway.
            Matcher kyQuyMatcher = KYQUY_PATTERN.matcher(content);
            if (kyQuyMatcher.find()) {
                String userId = kyQuyMatcher.group(1);
                walletService.processCollateralDeposit(
                        userId,
                        amount,
                        payload.getId(),
                        "Nạp tiền ký quỹ qua Sepay - " + payload.getGateway()
                );
                return ResponseEntity.ok("Collateral Deposit Processed");
            }

            // 5. Check for Wallet Deposit format: "VEC NAP [USER_ID]" or "NAP [USER_ID]"
            Matcher napMatcher = NAP_PATTERN.matcher(content);
            if (napMatcher.find()) {
                String userId = napMatcher.group(1);
                walletService.processSepayDeposit(
                        userId,
                        amount,
                        payload.getId(),
                        "Nạp tiền ví qua Sepay - " + payload.getGateway()
                );
                return ResponseEntity.ok("Deposit Processed");
            }

            log.warn("Unrecognized transfer content format: {}", content);
        }

        return ResponseEntity.ok("Received");
    }
}
