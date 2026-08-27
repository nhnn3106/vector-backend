package fit.iuh.se.paymentservice.security;

import fit.iuh.se.paymentservice.service.WalletKeyResolver;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;

import java.util.Set;

/**
 * Kiểm tra người gọi có thực sự sở hữu ví đang thao tác hay không.
 *
 * <p>So sánh trên khoá ví đã chuẩn hoá, nên vẫn đúng dù phía gọi đưa vào id hồ
 * sơ Fleet hay id người dùng IAM (xem {@link WalletKeyResolver}).
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class WalletAccessGuard {

    /** Vai trò được thao tác trên ví của người khác (duyệt lệnh rút, đối soát). */
    private static final Set<String> BACK_OFFICE_ROLES = Set.of("ROLE_SUPER_ADMIN", "ROLE_INTERNAL");

    private final WalletKeyResolver walletKeyResolver;

    public String currentUserId() {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        if (authentication == null || authentication.getName() == null) {
            throw new AccessDeniedException("Không xác định được người dùng từ token.");
        }
        return authentication.getName();
    }

    public boolean isBackOffice() {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        if (authentication == null) {
            return false;
        }
        return authentication.getAuthorities().stream()
                .map(GrantedAuthority::getAuthority)
                .anyMatch(BACK_OFFICE_ROLES::contains);
    }

    /** Ném {@link AccessDeniedException} nếu người gọi không sở hữu ví này. */
    public void assertCanAccessWallet(String walletUserId) {
        if (isBackOffice()) {
            return;
        }
        String callerId = currentUserId();
        if (callerId.equals(walletKeyResolver.canonical(walletUserId))) {
            return;
        }
        log.warn("Người dùng {} bị chặn khi truy cập ví {}.", callerId, walletUserId);
        throw new AccessDeniedException("Bạn không có quyền thao tác trên ví này.");
    }
}
