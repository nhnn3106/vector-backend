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
import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@RestController
@RequestMapping({"/api/v1/payments", "/api/v1/sepay"})
@RequiredArgsConstructor
@Slf4j
public class SepayWebhookController {

    private final WalletService walletService;

    @Value("${sepay.webhook.api-key}")
    private String sepayApiKey;

    // Mã ngắn tự sinh (xem WalletService#DEPOSIT_CODE_ALPHABET) chỉ gồm chữ và
    // số, KHÔNG có "-"/"_". Phải khớp chặt vậy vì ngân hàng (MB) hay nối thêm
    // hậu tố ngay sau nội dung không có khoảng trắng, ví dụ
    // "...VEC NAP YSCU6H5K- Ma GD ACSP/1B037016" — nếu cho phép "-" trong nhóm
    // bắt, regex nuốt luôn dấu gạch ngang đó vào mã, tra Redis sai và không
    // cộng được tiền vào ví.
    private static final Pattern NAP_PATTERN = Pattern.compile(
            "^.*(?:VEC\\s+)?NAP\\s+([A-Z0-9]+).*$",
            Pattern.CASE_INSENSITIVE
    );

    private static final Pattern KYQUY_PATTERN = Pattern.compile(
            "^.*VEC\\s+KYQUY\\s+([A-Z0-9]+).*$",
            Pattern.CASE_INSENSITIVE
    );

    // Không cho "-"/"_" vào nhóm bắt, cùng lý do đã ghi ở NAP_PATTERN: ngân hàng
    // (MB) hay nối thêm hậu tố ngay sau nội dung, ví dụ
    // "VEC GIAO ORD94607898EFP001- Ma GD ACSP/ TN087534" — nếu cho phép "-"
    // trong nhóm bắt, regex nuốt luôn dấu gạch ngang đó vào orderCode, tra
    // Redis sai và bỏ sót khoản thu hộ thật (xem WalletService#normalizeOrderCode
    // — orderCode gốc như "ORD-946078-98EF-P001" cũng bị NGÂN HÀNG tự lược bỏ
    // hết dấu gạch ngang khi chuyển tiếp nội dung CK, nên hai bên phải chuẩn hoá
    // giống nhau mới khớp được).
    private static final Pattern GIAO_PATTERN = Pattern.compile(
            "^.*VEC\\s+GIAO\\s+([A-Z0-9]+).*$",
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

        // transferType = "in" la giao dich tien vao (Sepay gui chuoi, khong phai so).
        if ("in".equalsIgnoreCase(payload.getTransferType())) {
            String content = payload.getContent();
            BigDecimal amount = BigDecimal.valueOf(payload.getTransferAmount());

            // 1. Check for delivery goods-collection format: "VEC GIAO [ORDER_CODE]"
            Matcher giaoMatcher = GIAO_PATTERN.matcher(content);
            if (giaoMatcher.find()) {
                String orderCode = giaoMatcher.group(1).toUpperCase();
                walletService.processDeliveryCollectionPayment(orderCode, amount, payload.getId());
                return ResponseEntity.ok("Delivery Collection Processed");
            }

            // 2. Check for Collateral Deposit format: "VEC KYQUY [CODE]"
            // Must run before the NAP check below: "VEC KYQUY x" would also
            // satisfy NAP_PATTERN's loose "(?:VEC )?NAP ..." only if it literally
            // contained "NAP", which it doesn't — kept ordered defensively anyway.
            Matcher kyQuyMatcher = KYQUY_PATTERN.matcher(content);
            if (kyQuyMatcher.find()) {
                String code = kyQuyMatcher.group(1);
                Optional<String> userId = walletService.consumeDepositCode("KYQUY", code);
                if (userId.isEmpty()) {
                    log.warn("Collateral deposit code {} not found/expired for content: {}", code, content);
                    walletService.recordUnmatchedTransfer(
                            payload.getId(), amount, "Mã ký quỹ " + code + " hết hạn/đã dùng", content);
                    return ResponseEntity.ok("Collateral Deposit Code Not Found");
                }
                walletService.processCollateralDeposit(
                        userId.get(),
                        amount,
                        payload.getId(),
                        "Nạp tiền ký quỹ qua Sepay - " + payload.getGateway()
                );
                return ResponseEntity.ok("Collateral Deposit Processed");
            }

            // 3. Check for Wallet Deposit format: "VEC NAP [CODE]" or "NAP [CODE]"
            Matcher napMatcher = NAP_PATTERN.matcher(content);
            if (napMatcher.find()) {
                String code = napMatcher.group(1);
                Optional<String> userId = walletService.consumeDepositCode("NAP", code);
                if (userId.isEmpty()) {
                    log.warn("Wallet deposit code {} not found/expired for content: {}", code, content);
                    walletService.recordUnmatchedTransfer(
                            payload.getId(), amount, "Mã nạp ví " + code + " hết hạn/đã dùng", content);
                    return ResponseEntity.ok("Deposit Code Not Found");
                }
                walletService.processSepayDeposit(
                        userId.get(),
                        amount,
                        payload.getId(),
                        "Nạp tiền ví qua Sepay - " + payload.getGateway()
                );
                return ResponseEntity.ok("Deposit Processed");
            }

            log.warn("Unrecognized transfer content format: {}", content);
            walletService.recordUnmatchedTransfer(
                    payload.getId(), amount, "Nội dung không khớp định dạng VEC NAP/KYQUY/GIAO nào", content);
        }

        return ResponseEntity.ok("Received");
    }
}
