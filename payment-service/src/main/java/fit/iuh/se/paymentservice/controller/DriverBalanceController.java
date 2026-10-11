package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.security.WalletAccessGuard;
import fit.iuh.se.paymentservice.service.WalletService;
import lombok.RequiredArgsConstructor;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.web.bind.annotation.*;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

/**
 * Số dư khả dụng của các tài xế ứng viên — dispatcher hỏi trước khi chạy VRP
 * để không chào chuyến vượt quá số tiền tài xế ký quỹ được. Chỉ dịch vụ nội
 * bộ (hoặc back-office) gọi; gateway lọc bỏ khoá nội bộ do client tự gửi.
 */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/payments/internal/driver-balances")
public class DriverBalanceController {

    private static final int MAX_DRIVERS = 200;

    private final WalletService walletService;
    private final WalletAccessGuard walletAccessGuard;

    @PostMapping
    public Map<String, BigDecimal> availableBalances(@RequestBody Map<String, List<String>> body) {
        if (!walletAccessGuard.isBackOffice()) {
            throw new AccessDeniedException("Chỉ dịch vụ nội bộ được đọc số dư nhiều tài xế.");
        }
        List<String> driverIds = body == null ? List.of() : body.getOrDefault("driverIds", List.of());
        if (driverIds.size() > MAX_DRIVERS) {
            throw new IllegalArgumentException("Tối đa " + MAX_DRIVERS + " tài xế mỗi lần.");
        }
        return walletService.getAvailableBalances(driverIds);
    }
}
