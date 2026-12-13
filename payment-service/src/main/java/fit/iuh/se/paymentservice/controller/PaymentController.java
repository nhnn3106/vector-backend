package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.DriverEscrowHoldBatchDto;
import fit.iuh.se.paymentservice.dto.PaymentRequestDto;
import fit.iuh.se.paymentservice.dto.CodCollectionContractDto;
import fit.iuh.se.paymentservice.service.CodSettlementService;
import fit.iuh.se.paymentservice.service.DriverEscrowLedger;
import fit.iuh.se.paymentservice.service.OrderCodContractClient;
import fit.iuh.se.paymentservice.service.PaymentService;
import fit.iuh.se.paymentservice.service.WalletService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/v1/payments")
@RequiredArgsConstructor
public class PaymentController {

    private final PaymentService paymentService;
    private final WalletService walletService;
    private final OrderCodContractClient orderCodContractClient;
    private final CodSettlementService codSettlementService;

    // ── Trừ / giữ / nhả tiền ví theo userId truyền vào — chỉ dịch vụ nội bộ ──
    // Trước đây chỉ cần đăng nhập: doanh nghiệp tự gọi /release?action=REFUND
    // là lấy lại phí ship đang giữ của đơn đã giao, hoặc giữ/trừ ví người khác.
    // Lời gọi hợp lệ duy nhất là order-service (RestTemplate gắn khoá nội bộ).

    @PostMapping("/order")
    public ResponseEntity<String> processOrderPayment(
            @RequestBody PaymentRequestDto requestDto,
            Authentication authentication) {
        assertInternal(authentication);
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
            @RequestParam(required = false) String orderCode,
            Authentication authentication) {
        assertInternal(authentication);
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
            @RequestParam(required = false) String orderCode,
            Authentication authentication) {
        assertInternal(authentication);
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

    /**
     * Giữ ký quỹ đồng bộ lúc nhận chuyến (dispatcher-service). 409 khi số dư
     * không đủ — không đơn nào bị giữ, chuyến vẫn ở trạng thái chào.
     */
    @PostMapping("/driver-escrow/hold-batch")
    public ResponseEntity<?> holdDriverEscrowBatch(
            @RequestBody DriverEscrowHoldBatchDto request,
            Authentication authentication) {
        assertInternal(authentication);
        if (request == null || request.getDriverId() == null || request.getHolds() == null
                || request.getHolds().stream().anyMatch(java.util.Objects::isNull)) {
            return ResponseEntity.badRequest().body("driverId and holds are required.");
        }
        try {
            var receipt = walletService.holdDriverEscrowBatch(request.getDriverId(), request.getOperationId(), request.getHolds().stream()
                    .map(hold -> new DriverEscrowLedger.HoldRequest(
                            hold.getOrderId(), hold.getOrderCode(), hold.getAmount(), hold.getHoldKey()))
                    .toList());
            return ResponseEntity.ok(receipt);
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        } catch (IllegalStateException e) {
            return ResponseEntity.status(HttpStatus.CONFLICT).body(e.getMessage());
        }
    }

    @PostMapping("/driver-escrow/release-holds")
    public ResponseEntity<String> releaseDriverEscrowHolds(
            @RequestBody DriverEscrowHoldBatchDto request,
            Authentication authentication) {
        assertInternal(authentication);
        if (request == null || request.getDriverId() == null || request.getHolds() == null
                || request.getHolds().stream().anyMatch(java.util.Objects::isNull)) {
            return ResponseEntity.badRequest().body("driverId and holds are required.");
        }
        try {
            walletService.releaseDriverEscrowHolds(request.getDriverId(), request.getOperationId(), request.getHolds().stream()
                    .map(hold -> new DriverEscrowLedger.ReleaseRequest(hold.getHoldKey(), hold.getReservationId())).toList());
            return ResponseEntity.ok("Driver escrow holds released");
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        } catch (IllegalStateException e) {
            return ResponseEntity.status(HttpStatus.CONFLICT).body(e.getMessage());
        }
    }

    @PostMapping("/driver-escrow/refund")
    public ResponseEntity<String> refundDriverEscrow(
            @RequestParam String driverId,
            @RequestParam String orderId,
            @RequestParam(required = false) String orderCode,
            @RequestParam(required = false) String paymentMethod,
            @RequestParam BigDecimal amount,
            @RequestParam(required = false) List<String> shipmentUnitIds,
            Authentication authentication) {
        assertInternal(authentication);
        CodCollectionContractDto contract = orderCodContractClient.get(orderId, driverId, shipmentUnitIds);
        // Có thu tiền người nhận (COD, hoặc PREPAID còn tiền hàng chưa "Đã thanh
        // toán") thì đi qua cod_settlements để đóng luôn phần thu hộ đang mở.
        boolean collects = contract.collectsFromRecipient();
        if (collects && contract.isPartialRelease()) {
            // Huỷ một phần: chỉ nhả ký quỹ các kiện bị huỷ. Huỷ cả phần thu hộ COD
            // (cancel) sẽ làm mất tiền hàng của kiện tài xế đã giao trước đó (F-01).
            codSettlementService.releaseEscrowForUnits(contract);
        } else if (collects) {
            // Tài xế gặp sự cố trên chặng hoàn đã bàn giao kiện cho tài xế thay: nhả
            // ký quỹ của họ dù đơn còn đang hoàn (người thay giữ ký quỹ riêng).
            if ("RETURNING".equalsIgnoreCase(contract.getOrderStatus()) && !contract.isHandoffRelease()) {
                throw new IllegalStateException("RETURNING is not a terminal refund state.");
            }
            codSettlementService.cancel(contract);
        } else {
            walletService.refundDriverEscrow(
                    contract.getDriverUserId(), contract.getOrderId(), contract.getOrderCode(), contract.getDeclaredValue());
        }
        return ResponseEntity.ok("Driver escrow refunded successfully");
    }

    /**
     * order-service hỏi trước khi tạo đơn: ví âm (còn nợ cước/phí hoàn của đơn
     * giao không thành công) thì không cho tạo đơn mới tới khi nạp đủ.
     */
    @GetMapping("/business-balance")
    public ResponseEntity<Map<String, Object>> businessBalance(
            @RequestParam String userId,
            Authentication authentication) {
        assertInternal(authentication);
        return ResponseEntity.ok(Map.of("userId", userId, "balance", walletService.getBusinessBalance(userId)));
    }

    private void assertInternal(Authentication authentication) {
        boolean internal = authentication != null && authentication.getAuthorities().stream()
                .anyMatch(authority -> "ROLE_INTERNAL".equals(authority.getAuthority()));
        if (!internal) {
            throw new AccessDeniedException("Internal service authentication is required.");
        }
    }
}
