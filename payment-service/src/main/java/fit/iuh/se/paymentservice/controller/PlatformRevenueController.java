package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.security.WalletAccessGuard;
import fit.iuh.se.paymentservice.service.PlatformRevenueBackfillService;
import fit.iuh.se.paymentservice.service.PlatformRevenueReportService;
import lombok.RequiredArgsConstructor;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.web.bind.annotation.*;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;

/**
 * Báo cáo doanh thu nền tảng cho quản trị viên tài chính (SUPER_ADMIN). Điều
 * phối viên không xem được: {@link WalletAccessGuard#isBackOffice()} chỉ nhận
 * SUPER_ADMIN và khoá nội bộ.
 */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/payments/admin/revenue")
public class PlatformRevenueController {

    private final PlatformRevenueReportService reportService;
    private final PlatformRevenueBackfillService backfillService;
    private final WalletAccessGuard walletAccessGuard;

    /** Mặc định từ đầu tháng tới hôm nay (giờ Việt Nam); {@code groupBy} = day | month. */
    @GetMapping
    public Map<String, Object> report(
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate fromDate,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate toDate,
            @RequestParam(defaultValue = "day") String groupBy) {
        assertFinanceAdmin();
        return reportService.report(fromDate, toDate, groupBy);
    }

    @GetMapping("/entries")
    public List<Map<String, Object>> entries(
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate fromDate,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate toDate) {
        assertFinanceAdmin();
        return reportService.entries(fromDate, toDate);
    }

    /** Ghi bù các khoản phát sinh trước khi có sổ; chạy lại không cộng trùng. */
    @PostMapping("/backfill")
    public Map<String, Object> backfill() {
        assertFinanceAdmin();
        return backfillService.backfill();
    }

    private void assertFinanceAdmin() {
        if (!walletAccessGuard.isBackOffice()) {
            throw new AccessDeniedException("Báo cáo doanh thu chỉ dành cho quản trị viên tài chính.");
        }
    }
}
