package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.BankAccountDto;
import fit.iuh.se.paymentservice.dto.WithdrawalCreateDto;
import fit.iuh.se.paymentservice.dto.WithdrawalDecisionDto;
import fit.iuh.se.paymentservice.entity.BankAccount;
import fit.iuh.se.paymentservice.entity.WithdrawalRequest;
import fit.iuh.se.paymentservice.security.WalletAccessGuard;
import fit.iuh.se.paymentservice.service.WithdrawalService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.web.bind.annotation.*;

import java.util.List;

/**
 * Rút tiền và sổ tài khoản ngân hàng nhận tiền.
 *
 * <p>Chủ ví luôn lấy từ token chứ không nhận qua đường dẫn — endpoint chuyển
 * tiền mà cho client tự khai mình là ai thì coi như không có xác thực. Riêng
 * các endpoint dành cho kế toán yêu cầu vai trò back-office.
 */
@RestController
@RequestMapping("/api/v1/wallets")
@RequiredArgsConstructor
public class WithdrawalController {

    private final WithdrawalService withdrawalService;
    private final WalletAccessGuard walletAccessGuard;

    // ── Tài khoản ngân hàng của chính mình ─────────────────────────────────

    @GetMapping("/bank-accounts")
    public ResponseEntity<List<BankAccount>> getMyBankAccounts(
            @RequestParam(required = false) String walletUserId) {
        return ResponseEntity.ok(withdrawalService.getBankAccounts(resolveWalletUserId(walletUserId)));
    }

    @PostMapping("/bank-accounts")
    public ResponseEntity<BankAccount> addBankAccount(
            @Valid @RequestBody BankAccountDto dto,
            @RequestParam(required = false) String walletUserId) {
        return ResponseEntity.ok(withdrawalService.addBankAccount(resolveWalletUserId(walletUserId), dto));
    }

    @PatchMapping("/bank-accounts/{id}/default")
    public ResponseEntity<BankAccount> setDefaultBankAccount(
            @PathVariable Long id,
            @RequestParam(required = false) String walletUserId) {
        return ResponseEntity.ok(withdrawalService.setDefaultBankAccount(resolveWalletUserId(walletUserId), id));
    }

    @DeleteMapping("/bank-accounts/{id}")
    public ResponseEntity<Void> deleteBankAccount(
            @PathVariable Long id,
            @RequestParam(required = false) String walletUserId) {
        withdrawalService.deleteBankAccount(resolveWalletUserId(walletUserId), id);
        return ResponseEntity.noContent().build();
    }

    // ── Lệnh rút của chính mình ────────────────────────────────────────────

    @GetMapping("/withdrawals")
    public ResponseEntity<List<WithdrawalRequest>> getMyWithdrawals(
            @RequestParam(required = false) String walletUserId) {
        return ResponseEntity.ok(withdrawalService.getWithdrawals(resolveWalletUserId(walletUserId)));
    }

    @PostMapping("/withdrawals")
    public ResponseEntity<WithdrawalRequest> requestWithdrawal(
            @Valid @RequestBody WithdrawalCreateDto dto,
            @RequestParam(required = false) String walletUserId) {
        return ResponseEntity.ok(withdrawalService.requestWithdrawal(resolveWalletUserId(walletUserId), dto));
    }

    // ── Duyệt lệnh, dành cho kế toán ───────────────────────────────────────

    @GetMapping("/withdrawals/pending")
    public ResponseEntity<List<WithdrawalRequest>> getPendingWithdrawals() {
        assertBackOffice();
        return ResponseEntity.ok(withdrawalService.getPendingWithdrawals());
    }

    @PostMapping("/withdrawals/{id}/approve")
    public ResponseEntity<WithdrawalRequest> approveWithdrawal(@PathVariable Long id) {
        assertBackOffice();
        return ResponseEntity.ok(withdrawalService.approveWithdrawal(id, walletAccessGuard.currentUserId()));
    }

    @PostMapping("/withdrawals/{id}/reject")
    public ResponseEntity<WithdrawalRequest> rejectWithdrawal(
            @PathVariable Long id,
            @RequestBody(required = false) WithdrawalDecisionDto dto) {
        assertBackOffice();
        String reason = dto != null ? dto.getRejectReason() : null;
        return ResponseEntity.ok(
                withdrawalService.rejectWithdrawal(id, walletAccessGuard.currentUserId(), reason));
    }

    // ── Hỗ trợ ─────────────────────────────────────────────────────────────

    /**
     * Mặc định thao tác trên ví của chính người gọi.
     *
     * <p>{@code walletUserId} chỉ để xử lý giai đoạn khoá ví chưa thống nhất:
     * ví tài xế đang khoá theo id hồ sơ Fleet chứ không phải id người dùng IAM
     * trong token. Giá trị truyền vào vẫn phải qua kiểm tra quyền sở hữu, nên
     * không thể dùng nó để chạm vào ví người khác.
     */
    private String resolveWalletUserId(String requested) {
        if (requested == null || requested.isBlank()) {
            return walletAccessGuard.currentUserId();
        }
        walletAccessGuard.assertCanAccessWallet(requested);
        return requested;
    }

    private void assertBackOffice() {
        if (!walletAccessGuard.isBackOffice()) {
            throw new AccessDeniedException("Chỉ quản trị viên mới được duyệt lệnh rút tiền.");
        }
    }
}
