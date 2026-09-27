package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.PaymentRequestDto;
import fit.iuh.se.paymentservice.dto.CodCollectionContractDto;
import fit.iuh.se.paymentservice.service.CodSettlementService;
import fit.iuh.se.paymentservice.service.OrderCodContractClient;
import fit.iuh.se.paymentservice.service.PaymentService;
import fit.iuh.se.paymentservice.service.WalletService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.math.BigDecimal;

@RestController
@RequestMapping("/api/v1/payments")
@RequiredArgsConstructor
public class PaymentController {

    private final PaymentService paymentService;
    private final WalletService walletService;
    private final OrderCodContractClient orderCodContractClient;
    private final CodSettlementService codSettlementService;

    @PostMapping("/order")
    public ResponseEntity<String> processOrderPayment(@RequestBody PaymentRequestDto requestDto) {
        boolean success = paymentService.processOrderPayment(requestDto);
        if (success) {
            return ResponseEntity.ok("Payment processed successfully");
        } else {
            return ResponseEntity.badRequest().body("Insufficient balance or error processing payment");
        }
    }

    @PostMapping("/hold")
    public ResponseEntity<String> holdFunds(
            @RequestParam String userId,
            @RequestParam BigDecimal amount,
            @RequestParam(required = false) String orderId,
            @RequestParam(required = false) String orderCode) {
        try {
            walletService.holdFunds(userId, amount, orderId, orderCode);
            return ResponseEntity.ok("Funds held successfully");
        } catch (IllegalStateException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    @PostMapping("/release")
    public ResponseEntity<String> releaseFunds(
            @RequestParam String userId,
            @RequestParam BigDecimal amount,
            @RequestParam String action, // "SETTLE" or "REFUND"
            @RequestParam(required = false) String orderId,
            @RequestParam(required = false) String orderCode) {
        try {
            walletService.releaseFunds(userId, amount, action, orderId, orderCode);
            return ResponseEntity.ok("Funds released successfully");
        } catch (IllegalStateException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    // ── Escrow tài xế — chỉ order-service gọi nội bộ khi đơn ĐÃ LẤY HÀNG/HUỶ ──

    @PostMapping("/driver-escrow/hold")
    public ResponseEntity<String> holdDriverEscrow(
            @RequestParam String driverId,
            @RequestParam String orderId,
            @RequestParam(required = false) String orderCode,
            @RequestParam BigDecimal amount,
            @RequestParam(required = false) String holdKey,
            Authentication authentication) {
        assertInternal(authentication);
        try {
            walletService.holdDriverEscrow(driverId, orderId, orderCode, amount, holdKey);
            return ResponseEntity.ok("Driver escrow held successfully");
        } catch (IllegalStateException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    @PostMapping("/driver-escrow/refund")
    public ResponseEntity<String> refundDriverEscrow(
            @RequestParam String driverId,
            @RequestParam String orderId,
            @RequestParam(required = false) String orderCode,
            @RequestParam(required = false) String paymentMethod,
            @RequestParam BigDecimal amount,
            Authentication authentication) {
        assertInternal(authentication);
        CodCollectionContractDto contract = orderCodContractClient.get(orderId, driverId);
        if ("COD".equalsIgnoreCase(contract.getPaymentMethod())) {
            if ("RETURNING".equalsIgnoreCase(contract.getOrderStatus())) {
                throw new IllegalStateException("RETURNING is not a terminal refund state.");
            }
            codSettlementService.cancel(contract);
        } else {
            walletService.refundDriverEscrow(
                    contract.getDriverUserId(), contract.getOrderId(), contract.getOrderCode(), contract.getDeclaredValue());
        }
        return ResponseEntity.ok("Driver escrow refunded successfully");
    }

    private void assertInternal(Authentication authentication) {
        boolean internal = authentication != null && authentication.getAuthorities().stream()
                .anyMatch(authority -> "ROLE_INTERNAL".equals(authority.getAuthority()));
        if (!internal) {
            throw new AccessDeniedException("Internal service authentication is required.");
        }
    }
}
