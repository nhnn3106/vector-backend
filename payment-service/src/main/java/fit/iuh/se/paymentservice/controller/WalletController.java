package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.DeliveryCollectionQrDto;
import fit.iuh.se.paymentservice.dto.DeliveryCollectionStatusDto;
import fit.iuh.se.paymentservice.dto.CodCollectionContractDto;
import fit.iuh.se.paymentservice.dto.DriverAdvanceRequestDto;
import fit.iuh.se.paymentservice.dto.WalletDepositQrDto;
import fit.iuh.se.paymentservice.dto.PaymentReviewRequest;
import fit.iuh.se.paymentservice.entity.DriverAdvanceT0;
import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.security.WalletAccessGuard;
import fit.iuh.se.paymentservice.service.CashflowAllocationService;
import fit.iuh.se.paymentservice.service.MarginLoanService;
import fit.iuh.se.paymentservice.service.OrderCodContractClient;
import fit.iuh.se.paymentservice.service.WalletService;
import fit.iuh.se.paymentservice.service.PaymentReviewService;
import lombok.RequiredArgsConstructor;
import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.Authentication;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.*;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

/**
 * Mọi endpoint đọc hoặc thay đổi số dư đều đi qua {@link WalletAccessGuard}.
 * Trước đây chỉ cần biết id là xem được ví và ứng tiền của người khác.
 */
@RestController
@RequestMapping("/api/v1/wallets")
@RequiredArgsConstructor
public class WalletController {

    private final WalletService walletService;
    private final MarginLoanService marginLoanService;
    private final CashflowAllocationService cashflowAllocationService;
    private final WalletAccessGuard walletAccessGuard;
    private final OrderCodContractClient orderCodContractClient;
    private final PaymentReviewService paymentReviewService;

    @GetMapping("/user/{userId}")
    public ResponseEntity<Wallet> getWalletByUserId(@PathVariable String userId) {
        walletAccessGuard.assertCanAccessWallet(userId);
        return ResponseEntity.ok(walletService.getOrCreateWallet(userId));
    }

    /** Mã VietQR để nạp tiền vào ví; webhook Sepay tự ghi có khi tiền về. */
    @GetMapping("/deposit/qr/{userId}")
    public ResponseEntity<WalletDepositQrDto> getDepositQr(
            @PathVariable String userId,
            @RequestParam(required = false) BigDecimal amount) {
        walletAccessGuard.assertCanAccessWallet(userId);
        return ResponseEntity.ok(walletService.generateDepositQr(userId, amount));
    }

    /** Mã VietQR để nạp tiền ký quỹ — điều kiện để dispatcher giao đơn cho tài xế. */
    @GetMapping("/collateral/qr/{userId}")
    public ResponseEntity<WalletDepositQrDto> getCollateralDepositQr(
            @PathVariable String userId,
            @RequestParam(required = false) BigDecimal amount) {
        walletAccessGuard.assertCanAccessWallet(userId);
        return ResponseEntity.ok(walletService.generateCollateralDepositQr(userId, amount));
    }

    /**
     * QR để khách nhận hàng chuyển khoản tiền hàng thay vì trả tiền mặt cho tài
     * xế. Chỉ tài xế của chính đơn đó (hoặc back-office) mới gọi được — kiểm qua
     * {@code driverId}, giống các endpoint ví khác của tài xế.
     */
    @GetMapping("/delivery-collection/qr")
    public ResponseEntity<DeliveryCollectionQrDto> getDeliveryCollectionQr(
            @RequestParam String orderId,
            @RequestParam(required = false) String orderCode,
            @RequestParam String driverId,
            @RequestParam(required = false) String businessUserId,
            @RequestParam(required = false) BigDecimal declaredValue) {
        // orderCode/businessUserId/declaredValue are accepted only for app
        // compatibility; the contract from order-service is authoritative.
        CodCollectionContractDto contract = orderCodContractClient.get(orderId, driverId);
        walletAccessGuard.assertCanAccessWallet(contract.getDriverUserId());
        return ResponseEntity.ok(walletService.generateDeliveryCollectionQr(contract));
    }

    /**
     * App tài xế poll endpoint này sau khi hiện QR thu hộ, để biết khách đã
     * chuyển khoản thành công (webhook Sepay khớp) hay chưa trước khi cho
     * hoàn tất giao hàng.
     */
    @GetMapping("/delivery-collection/status")
    public ResponseEntity<DeliveryCollectionStatusDto> getDeliveryCollectionStatus(
            @RequestParam String orderId,
            @RequestParam String driverId) {
        CodCollectionContractDto contract = orderCodContractClient.get(orderId, driverId);
        walletAccessGuard.assertCanAccessWallet(contract.getDriverUserId());
        return ResponseEntity.ok(walletService.getDeliveryCollectionStatus(orderId, contract.getDriverUserId()));
    }

    @PostMapping("/advance-t0")
    public ResponseEntity<DriverAdvanceT0> requestAdvanceT0(@RequestBody DriverAdvanceRequestDto requestDto) {
        walletAccessGuard.assertCanAccessWallet(requestDto.getDriverId());
        return ResponseEntity.ok(walletService.requestAdvanceT0(requestDto));
    }

    @GetMapping("/advance-t0/history/{driverId}")
    public ResponseEntity<List<DriverAdvanceT0>> getAdvancesByDriverId(@PathVariable String driverId) {
        walletAccessGuard.assertCanAccessWallet(driverId);
        return ResponseEntity.ok(walletService.getAdvancesByDriverId(driverId));
    }

    @GetMapping("/transactions/{userId}")
    public ResponseEntity<List<PaymentTransaction>> getTransactionsByUserId(@PathVariable String userId) {
        walletAccessGuard.assertCanAccessWallet(userId);
        return ResponseEntity.ok(walletService.getTransactionsByUserId(userId));
    }

    @GetMapping("/reviews")
    public ResponseEntity<List<PaymentTransaction>> getPendingPaymentReviews() {
        assertBackOffice();
        return ResponseEntity.ok(paymentReviewService.findPendingReviews());
    }

    /**
     * Closes an unmatched bank transfer without moving wallet money. Crediting a wallet requires
     * a separately verified reconciliation contract and is intentionally not inferred here.
     */
    @PostMapping("/reviews/{transactionId}/dismiss")
    public ResponseEntity<PaymentTransaction> dismissPaymentReview(
            @PathVariable Long transactionId,
            @Valid @RequestBody PaymentReviewRequest request,
            Authentication authentication) {
        assertBackOffice();
        return ResponseEntity.ok(paymentReviewService.dismiss(
                transactionId, request.getReason(), authentication.getName()));
    }

    /**
     * Dispatcher hỏi trước mỗi lượt điều phối để không giao đơn cho tài xế chưa
     * ký quỹ. Chỉ dành cho lời gọi nội bộ.
     */
    @PostMapping("/deposit-insufficient")
    public ResponseEntity<Map<String, Object>> findDepositInsufficientDrivers(@RequestBody Map<String, List<String>> payload) {
        assertBackOffice();
        List<String> insufficientDriverIds = walletService.findDepositInsufficientDrivers(payload.get("driverIds"));
        return ResponseEntity.ok(Map.of("insufficientDriverIds", insufficientDriverIds));
    }

    // ── Vay ký quỹ ─────────────────────────────────────────────────────────

    @PostMapping("/margin-loan/request")
    public ResponseEntity<Map<String, Object>> requestMarginLoan(@RequestBody Map<String, Object> payload) {
        String driverId = String.valueOf(payload.get("driverId"));
        walletAccessGuard.assertCanAccessWallet(driverId);
        BigDecimal amount = new BigDecimal(String.valueOf(payload.get("amount")));

        // Ngoại lệ do GlobalExceptionHandler xử lý; không nuốt lỗi thành 400 chung chung.
        marginLoanService.requestMarginLoan(driverId, amount);
        return ResponseEntity.ok(Map.of(
                "message", "Giải ngân vay ký quỹ thành công.",
                "amount", amount));
    }

    /** Điều kiện vay hiện tại của tài xế, để app hiện rõ còn thiếu gì. */
    @GetMapping("/margin-loan/eligibility/{driverId}")
    public ResponseEntity<MarginLoanService.MarginLoanEligibility> getMarginLoanEligibility(
            @PathVariable String driverId) {
        walletAccessGuard.assertCanAccessWallet(driverId);
        return ResponseEntity.ok(marginLoanService.checkEligibility(driverId));
    }

    // ── Công cụ nội bộ ─────────────────────────────────────────────────────

    @PostMapping("/waterfall/test-trip-earnings")
    public ResponseEntity<Map<String, Object>> testTripEarningsWaterfall(@RequestBody Map<String, Object> payload) {
        assertBackOffice();
        String driverId = String.valueOf(payload.get("driverId"));
        String tripId = String.valueOf(payload.get("tripId"));
        BigDecimal grossEarnings = new BigDecimal(String.valueOf(payload.get("grossEarnings")));
        BigDecimal platformFeeRate = new BigDecimal(String.valueOf(payload.get("platformFeeRate")));

        cashflowAllocationService.processTripGrossEarnings(driverId, tripId, grossEarnings, platformFeeRate);
        return ResponseEntity.ok(Map.of("message", "Đã cấn trừ dòng tiền cho chuyến " + tripId));
    }

    /**
     * Dựng số liệu ví cho demo. Chỉ tồn tại ở profile {@code dev} — endpoint đặt
     * thẳng hạn mức tín dụng và dư nợ COD mà chạy được trên môi trường thật thì
     * chẳng khác nào cửa hậu.
     */
    @Profile("dev")
    @PostMapping("/user/{userId}/setup-mock")
    public ResponseEntity<Wallet> setupMockWallet(@PathVariable String userId, @RequestBody Map<String, Object> payload) {
        assertBackOffice();
        return ResponseEntity.ok(walletService.setupDemoWallet(userId, payload));
    }

    /**
     * Giả lập một khoản chuyển khoản Sepay đã báo có, để driver-simulator nạp
     * tiền/ký quỹ thử nghiệm mà không cần quét QR và chờ webhook ngân hàng
     * thật. Chỉ tồn tại ở profile {@code dev}; đi đúng đường ghi sổ
     * (processSepayDeposit/processCollateralDeposit) nên vẫn tạo
     * PaymentTransaction và hiện trong lịch sử giao dịch như một lần nạp thật.
     * Dùng {@link WalletAccessGuard#assertCanAccessWallet} thay vì back-office
     * vì đây là tài xế tự nạp ví của chính mình, giống mọi endpoint ví khác.
     *
     * TẠM TẮT: ví demo đang có quá nhiều tiền và cần kiểm tra luồng thanh toán
     * thật (giữ tiền doanh nghiệp lúc đặt đơn / ký quỹ tài xế lúc lấy hàng) mà
     * không bị nhiễu bởi nạp giả lập. {@code @Profile("dev")} ở đây vốn không
     * chặn được gì (method-level, không phải class/@Bean — Spring bỏ qua), nên
     * chặn cứng bằng exception cho tới khi việc kiểm tra xong; gỡ bỏ khối chặn
     * này để bật lại.
     */
    @Profile("dev")
    @PostMapping("/user/{userId}/simulate-deposit")
    public ResponseEntity<Wallet> simulateDeposit(@PathVariable String userId, @RequestBody Map<String, Object> payload) {
        throw new AccessDeniedException("Nạp tiền/ký quỹ giả lập đang tạm tắt để kiểm tra luồng thanh toán thật.");
    }

    private void assertBackOffice() {
        if (!walletAccessGuard.isBackOffice()) {
            throw new AccessDeniedException("Chức năng này chỉ dành cho quản trị viên.");
        }
    }
}
