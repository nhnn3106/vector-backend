package fit.iuh.se.storageservice.security;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.JwtException;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.authentication.WebAuthenticationDetailsSource;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;
import org.springframework.web.filter.OncePerRequestFilter;

import javax.crypto.SecretKey;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;

/**
 * Xác minh JWT do iam-service phát hành, hoặc khoá nội bộ cho các lời gọi
 * service-to-service.
 *
 * Service tự kiểm chữ ký chứ không tin header danh tính của api-gateway: nếu
 * ai đó chạm thẳng được vào cổng nội bộ thì gateway không bảo vệ được gì.
 */
@Component
public class JwtAuthenticationFilter extends OncePerRequestFilter {

    private static final Logger log = LoggerFactory.getLogger(JwtAuthenticationFilter.class);

    /** Các service nội bộ (dispatcher, location, order) gọi nhau bằng khoá này. */
    public static final String INTERNAL_API_KEY_HEADER = "X-Internal-Api-Key";
    /** Tên hiển thị trong token (claim display_name), để ghi "ai sửa" vào nhật ký. */
    public static final String DISPLAY_NAME_ATTRIBUTE = "vector.displayName";

    private final SecretKey jwtSecretKey;
    private final byte[] internalApiKey;

    public JwtAuthenticationFilter(
            @Value("${app.jwt.secret}") String jwtSecret,
            @Value("${app.internal-api-key:}") String internalApiKey) {
        this.jwtSecretKey = Keys.hmacShaKeyFor(jwtSecret.getBytes(StandardCharsets.UTF_8));
        this.internalApiKey = internalApiKey.getBytes(StandardCharsets.UTF_8);
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain filterChain)
            throws ServletException, IOException {
        if (SecurityContextHolder.getContext().getAuthentication() == null) {
            authenticate(request);
        }
        filterChain.doFilter(request, response);
    }

    private void authenticate(HttpServletRequest request) {
        if (isInternalCaller(request)) {
            setAuthentication(request, "internal-service", List.of("INTERNAL"));
            return;
        }

        String token = resolveBearerToken(request);
        if (token == null) {
            return;
        }

        try {
            Claims claims = Jwts.parser()
                    .verifyWith(jwtSecretKey)
                    .build()
                    .parseSignedClaims(token)
                    .getPayload();
            setAuthentication(request, claims.getSubject(), extractRoles(claims));
            if (claims.get("display_name") instanceof String displayName) {
                request.setAttribute(DISPLAY_NAME_ATTRIBUTE, displayName);
            }
        } catch (JwtException | IllegalArgumentException ex) {
            // Để SecurityContext rỗng; entry point sẽ trả 401.
            log.debug("Token không hợp lệ trên {} {}: {}", request.getMethod(), request.getRequestURI(), ex.getMessage());
        }
    }

    private boolean isInternalCaller(HttpServletRequest request) {
        if (internalApiKey.length == 0) {
            return false;
        }
        String provided = request.getHeader(INTERNAL_API_KEY_HEADER);
        if (provided == null) {
            return false;
        }
        // So sánh theo thời gian hằng số để không rò rỉ độ dài khoá.
        return MessageDigest.isEqual(provided.getBytes(StandardCharsets.UTF_8), internalApiKey);
    }

    private String resolveBearerToken(HttpServletRequest request) {
        String header = request.getHeader("Authorization");
        if (StringUtils.hasText(header) && header.startsWith("Bearer ")) {
            return header.substring(7);
        }
        return null;
    }

    @SuppressWarnings("unchecked")
    private List<String> extractRoles(Claims claims) {
        Object roles = claims.get("roles");
        return roles instanceof List ? (List<String>) roles : List.of();
    }

    private void setAuthentication(HttpServletRequest request, String principal, List<String> roles) {
        var authorities = roles.stream()
                .map(role -> new SimpleGrantedAuthority(role.startsWith("ROLE_") ? role : "ROLE_" + role))
                .toList();
        var authentication = new UsernamePasswordAuthenticationToken(principal, null, authorities);
        authentication.setDetails(new WebAuthenticationDetailsSource().buildDetails(request));
        SecurityContextHolder.getContext().setAuthentication(authentication);
    }
}
