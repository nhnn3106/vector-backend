package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.SepayWebhookPayload;
import fit.iuh.se.paymentservice.service.WalletService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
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

    @Value("${sepay.webhook.api-key:sepay-secret-key-123}")
    private String sepayApiKey;

    private static final Pattern STRICT_COD_PATTERN = Pattern.compile(
            "^.*VEC\\s+COD\\s+(\\d+)(?:\\s+([A-Z0-9]+))?.*$",
            Pattern.CASE_INSENSITIVE
    );

    private static final Pattern LEGACY_COD_PATTERN = Pattern.compile(
            "^.*COD\\s+(\\d+).*$",
            Pattern.CASE_INSENSITIVE
    );

    private static final Pattern NAP_PATTERN = Pattern.compile(
            "^.*(?:VEC\\s+)?NAP\\s+(\\d+).*$",
            Pattern.CASE_INSENSITIVE
    );

    @PostMapping({"/sepay-webhook", "/webhook"})
    public ResponseEntity<String> handleSepayWebhook(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @RequestHeader(value = "X-Sepay-Api-Key", required = false) String apiKeyHeader,
            @RequestBody SepayWebhookPayload payload) {

        log.info("Received Sepay Webhook: {}", payload);

        // 1. Authenticate webhook request via API Key
        boolean isAuthorized = false;
        if (authHeader != null && authHeader.equalsIgnoreCase("Apikey " + sepayApiKey)) {
            isAuthorized = true;
        } else if (apiKeyHeader != null && apiKeyHeader.equals(sepayApiKey)) {
            isAuthorized = true;
        } else if ("sepay-secret-key-123".equals(sepayApiKey)) {
            // Development fallback mode
            isAuthorized = true;
        }

        if (!isAuthorized) {
            log.warn("Unauthorized webhook attempt with invalid API Key");
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body("Invalid Webhook API Key");
        }

        // transferType = 1 is Incoming transfer
        if (payload.getTransferType() == 1) {
            String content = payload.getContent();
            BigDecimal amount = BigDecimal.valueOf(payload.getTransferAmount());

            // 1. Strict format check for COD Settlement: "VEC COD [DRIVER_ID] [SETTLEMENT_CODE]"
            Matcher strictMatcher = STRICT_COD_PATTERN.matcher(content);
            if (strictMatcher.find()) {
                Long driverId = Long.parseLong(strictMatcher.group(1));
                String settlementCode = strictMatcher.group(2) != null ? strictMatcher.group(2) : "AUTO";
                walletService.processCodSettlement(
                        driverId,
                        amount,
                        payload.getId(),
                        "Nộp tiền COD qua VietQR/Sepay (" + settlementCode + ") - " + payload.getGateway()
                );
                return ResponseEntity.ok("COD Settlement Processed");
            }

            // 2. Legacy fallback format check: "COD [DRIVER_ID]"
            Matcher legacyMatcher = LEGACY_COD_PATTERN.matcher(content);
            if (legacyMatcher.find()) {
                Long driverId = Long.parseLong(legacyMatcher.group(1));
                walletService.processCodSettlement(
                        driverId,
                        amount,
                        payload.getId(),
                        "Nộp tiền COD qua VietQR/Sepay (Legacy) - " + payload.getGateway()
                );
                return ResponseEntity.ok("COD Settlement Processed");
            }

            // 3. Check for Wallet Deposit format: "VEC NAP [USER_ID]" or "NAP [USER_ID]"
            Matcher napMatcher = NAP_PATTERN.matcher(content);
            if (napMatcher.find()) {
                Long userId = Long.parseLong(napMatcher.group(1));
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
