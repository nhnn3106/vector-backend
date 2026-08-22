package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.SepayWebhookPayload;
import fit.iuh.se.paymentservice.service.WalletService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.math.BigDecimal;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@RestController
@RequestMapping("/api/v1/payments")
@RequiredArgsConstructor
@Slf4j
public class SepayWebhookController {

    private final WalletService walletService;

    @PostMapping("/sepay-webhook")
    public ResponseEntity<String> handleSepayWebhook(@RequestBody SepayWebhookPayload payload) {
        log.info("Received Sepay Webhook: {}", payload);

        // transferType = 1 is Incoming transfer
        if (payload.getTransferType() == 1) {
            String content = payload.getContent();
            BigDecimal amount = BigDecimal.valueOf(payload.getTransferAmount());

            // 1. Check for COD Settlement format: "COD [DRIVER_ID]" e.g., "COD 101"
            Pattern codPattern = Pattern.compile("COD\\s+(\\d+)", Pattern.CASE_INSENSITIVE);
            Matcher codMatcher = codPattern.matcher(content);

            if (codMatcher.find()) {
                Long driverId = Long.parseLong(codMatcher.group(1));
                walletService.processCodSettlement(
                        driverId,
                        amount,
                        payload.getId(),
                        "Nộp tiền COD qua VietQR/Sepay - " + payload.getGateway()
                );
                return ResponseEntity.ok("COD Settlement Processed");
            }

            // 2. Check for Wallet Deposit format: "NAP [USER_ID]" e.g., "NAP 101"
            Pattern napPattern = Pattern.compile("NAP\\s+(\\d+)", Pattern.CASE_INSENSITIVE);
            Matcher napMatcher = napPattern.matcher(content);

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
