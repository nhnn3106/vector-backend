package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.dto.response.ApiResponse;
import fit.iuh.se.orderservice.dto.response.BusinessStatementResponse;
import fit.iuh.se.orderservice.service.BusinessStatementService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDate;
import java.util.Set;
import java.util.UUID;

/**
 * Bảng kê đối soát (phiếu đối soát) của doanh nghiệp — chứng từ đối soát nội
 * bộ, không phải hoá đơn GTGT. Tách khỏi OrderController cho gọn; cùng quy tắc
 * khoá chủ sở hữu: doanh nghiệp chỉ lấy được bảng kê của chính mình (id lấy từ
 * JWT, không nhận từ client), quản trị viên chỉ định được doanh nghiệp bất kỳ.
 */
@Tag(name = "Business statements", description = "Reconciliation statements (not VAT invoices) for a business owner")
@RestController
@RequestMapping("/api/v1/orders/statements")
@RequiredArgsConstructor
public class BusinessStatementController {

    /** Xem tiền của doanh nghiệp khác là việc kế toán/quản trị, không mở cho điều phối viên. */
    private static final Set<String> FINANCE_ROLES = Set.of("ROLE_SUPER_ADMIN", "ROLE_INTERNAL");

    private final BusinessStatementService statementService;

    @Operation(summary = "My reconciliation statement",
            description = "Statement of the calling business owner for [fromDate, toDate] (Asia/Ho_Chi_Minh calendar days, "
                    + "default: current month). Orders are included by finalized date.")
    @GetMapping("/me")
    public ResponseEntity<ApiResponse<BusinessStatementResponse>> myStatement(
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate fromDate,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate toDate,
            Authentication authentication) {
        UUID callerId = CallerIdentity.userId(authentication);
        return ResponseEntity.ok(ApiResponse.success(statementService.build(callerId, fromDate, toDate)));
    }

    @Operation(summary = "Reconciliation statement of any business (admin)",
            description = "Same statement for the given business owner (IAM user id). Super admin / internal only.")
    @GetMapping
    public ResponseEntity<ApiResponse<BusinessStatementResponse>> statementOf(
            @RequestParam UUID customerId,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate fromDate,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate toDate,
            Authentication authentication) {
        CallerIdentity.requireAnyRole(authentication, FINANCE_ROLES);
        return ResponseEntity.ok(ApiResponse.success(statementService.build(customerId, fromDate, toDate)));
    }
}
