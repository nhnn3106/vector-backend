package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.WalletStatementRequest;
import fit.iuh.se.paymentservice.dto.WalletStatementResponse;
import fit.iuh.se.paymentservice.security.WalletAccessGuard;
import fit.iuh.se.paymentservice.service.WalletStatementService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Phần "đối soát ví" của bảng kê đối soát doanh nghiệp. Chỉ order-service
 * (khoá nội bộ) hoặc quản trị viên gọi: order-service đã khoá {@code userId}
 * theo JWT của doanh nghiệp trước khi hỏi sang đây, nên doanh nghiệp không
 * bao giờ tự chọn được ví của người khác. Gateway lọc bỏ khoá nội bộ do
 * client tự gửi, nên token doanh nghiệp gọi thẳng vào đây chỉ nhận 403.
 */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/payments/internal/wallet-statements")
public class WalletStatementController {

    private final WalletStatementService walletStatementService;
    private final WalletAccessGuard walletAccessGuard;

    @PostMapping
    public WalletStatementResponse build(@Valid @RequestBody WalletStatementRequest request) {
        if (!walletAccessGuard.isBackOffice()) {
            throw new AccessDeniedException("Chỉ dịch vụ nội bộ hoặc quản trị viên được lập bảng kê ví.");
        }
        return walletStatementService.build(request);
    }
}
