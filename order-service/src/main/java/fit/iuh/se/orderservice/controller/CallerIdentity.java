package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.exception.ForbiddenException;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.GrantedAuthority;

import java.util.Set;
import java.util.UUID;

/** Đọc danh tính người gọi từ JWT đã được JwtAuthenticationFilter xác thực. */
final class CallerIdentity {
    private CallerIdentity() {
    }

    static UUID userId(Authentication authentication) {
        if (authentication == null) {
            throw new ForbiddenException("Cần đăng nhập.");
        }
        try {
            return UUID.fromString(authentication.getName());
        } catch (IllegalArgumentException ex) {
            throw new ForbiddenException("Không xác định được người gọi.");
        }
    }

    static boolean hasAnyRole(Authentication authentication, Set<String> roles) {
        return authentication != null && authentication.getAuthorities().stream()
                .map(GrantedAuthority::getAuthority)
                .anyMatch(roles::contains);
    }

    static void requireAnyRole(Authentication authentication, Set<String> roles) {
        if (!hasAnyRole(authentication, roles)) {
            throw new ForbiddenException("Bạn không có quyền thực hiện thao tác này.");
        }
    }
}
