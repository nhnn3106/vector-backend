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
            // Assuming transfer content format: "NAP [USER_ID]" e.g., "NAP 12345"
            Pattern pattern = Pattern.compile("NAP\\s+(\\d+)", Pattern.CASE_INSENSITIVE);
            Matcher matcher = pattern.matcher(content);

            if (matcher.find()) {
                Long userId = Long.parseLong(matcher.group(1));
                BigDecimal amount = BigDecimal.valueOf(payload.getTransferAmount());
                
                walletService.processSepayDeposit(
                        userId, 
                        amount, 
                        payload.getId(), 
                        "Deposit via Sepay - " + payload.getGateway()
                );
            } else {
                log.warn("Invalid transfer content format: {}", content);
            }
        }

        return ResponseEntity.ok("Received");
    }
}
