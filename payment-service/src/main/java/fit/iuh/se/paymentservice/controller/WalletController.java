package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.CodCollectionRequestDto;
import fit.iuh.se.paymentservice.dto.CodOutstandingDto;
import fit.iuh.se.paymentservice.dto.CodSettlementQrDto;
import fit.iuh.se.paymentservice.dto.DeliveryCollectionQrDto;
import fit.iuh.se.paymentservice.dto.DriverAdvanceRequestDto;
import fit.iuh.se.paymentservice.dto.WalletDepositQrDto;
import fit.iuh.se.paymentservice.entity.DriverAdvanceT0;
import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.security.WalletAccessGuard;
import fit.iuh.se.paymentservice.service.CashflowAllocationService;
import fit.iuh.se.paymentservice.service.MarginLoanService;
import fit.iuh.se.paymentservice.service.WalletService;
import lombok.RequiredArgsConstructor;
import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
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
            @RequestParam String orderCode,
            @RequestParam String driverId,
            @RequestParam String businessUserId,
            @RequestParam BigDecimal codAmount,
            @RequestParam(required = false) BigDecimal declaredValue) {
        walletAccessGuard.assertCanAccessWallet(driverId);
        return ResponseEntity.ok(walletService.generateDeliveryCollectionQr(
                orderId, orderCode, driverId, businessUserId, codAmount, declaredValue));
    }

    @PostMapping("/cod/collect")
    public ResponseEntity<Wallet> recordCodCollection(@RequestBody CodCollectionRequestDto requestDto) {
        walletAccessGuard.assertCanAccessWallet(requestDto.getDriverId());
        return ResponseEntity.ok(walletService.recordCodCollection(requestDto));
    }

    @GetMapping("/cod/qr/{driverId}")
    public ResponseEntity<CodSettlementQrDto> getCodSettlementQr(@PathVariable String driverId) {
        walletAccessGuard.assertCanAccessWallet(driverId);
        return ResponseEntity.ok(walletService.generateCodSettlementQr(driverId));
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

    /**
     * Dispatcher hỏi trước mỗi lượt điều phối để không giao đơn COD cho tài xế
     * đang âm quỹ. Chỉ dành cho lời gọi nội bộ.
     */
    @PostMapping("/cod-locked")
    public ResponseEntity<Map<String, Object>> findCodLockedDrivers(@RequestBody Map<String, List<String>> payload) {
        assertBackOffice();
        List<String> lockedDriverIds = walletService.findCodLockedDrivers(payload.get("driverIds"));
        return ResponseEntity.ok(Map.of("lockedDriverIds", lockedDriverIds));
    }

    /**
     * Bảng COD chưa nộp cho kế toán: ai đang giữ tiền thu hộ và treo bao lâu.
     *
     * <p>Trả về toàn bộ chủ ví nên bắt buộc vai trò back-office — đây là loại
     * endpoint mà lộ ra là lộ cả sổ tài chính đội xe.
     */
    @GetMapping("/cod-outstanding")
    public ResponseEntity<List<CodOutstandingDto>> getCodOutstanding() {
        assertBackOffice();
        return ResponseEntity.ok(walletService.getCodOutstanding());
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
     */
    @Profile("dev")
    @PostMapping("/user/{userId}/simulate-deposit")
    public ResponseEntity<Wallet> simulateDeposit(@PathVariable String userId, @RequestBody Map<String, Object> payload) {
        walletAccessGuard.assertCanAccessWallet(userId);

        BigDecimal amount = new BigDecimal(String.valueOf(payload.get("amount")));
        if (amount.signum() <= 0) {
            throw new IllegalArgumentException("Số tiền nạp giả lập phải lớn hơn 0.");
        }
        boolean isCollateral = "COLLATERAL".equalsIgnoreCase(String.valueOf(payload.get("type")));
        String referenceCode = "SIM-" + java.util.UUID.randomUUID();
        String description = isCollateral ? "Nạp ký quỹ giả lập (driver-simulator)" : "Nạp tiền giả lập (driver-simulator)";

        if (isCollateral) {
            walletService.processCollateralDeposit(userId, amount, referenceCode, description);
        } else {
            walletService.processSepayDeposit(userId, amount, referenceCode, description);
        }
        return ResponseEntity.ok(walletService.getOrCreateWallet(userId));
    }

    private void assertBackOffice() {
        if (!walletAccessGuard.isBackOffice()) {
            throw new AccessDeniedException("Chức năng này chỉ dành cho quản trị viên.");
        }
    }
}
