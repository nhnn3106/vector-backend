package fit.iuh.se.storageservice.security;

import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;

import javax.crypto.SecretKey;
import java.nio.charset.StandardCharsets;
import java.util.Date;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Kiểm thử bảo mật cho JwtAuthenticationFilter. File này giống hệt ở order,
 * payment, fleet, storage (chỉ khác dòng package) — xem scripts/check-shared-copies.sh.
 */
class JwtAuthenticationFilterTest {

    private static final String SECRET = "unit-test-secret-unit-test-secret-0123456789";
    private static final String INTERNAL_KEY = "internal-key-for-tests";

    private final SecretKey signingKey = Keys.hmacShaKeyFor(SECRET.getBytes(StandardCharsets.UTF_8));

    @BeforeEach
    @AfterEach
    void clearContext() {
        SecurityContextHolder.clearContext();
    }

    private JwtAuthenticationFilter filter(String internalKey) {
        return new JwtAuthenticationFilter(SECRET, internalKey);
    }

    private String token(SecretKey key, Date expiration, List<String> roles) {
        var builder = Jwts.builder().subject("user-1").expiration(expiration);
        if (roles != null) {
            builder.claim("roles", roles);
        }
        return builder.signWith(key).compact();
    }

    private Date inOneHour() {
        return new Date(System.currentTimeMillis() + 3_600_000L);
    }

    private MockFilterChain run(JwtAuthenticationFilter filter, MockHttpServletRequest request) throws Exception {
        MockFilterChain chain = new MockFilterChain();
        filter.doFilter(request, new MockHttpServletResponse(), chain);
        return chain;
    }

    private MockHttpServletRequest bearer(String token) {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/x");
        request.addHeader("Authorization", "Bearer " + token);
        return request;
    }

    private List<String> authorities(Authentication authentication) {
        return authentication.getAuthorities().stream().map(GrantedAuthority::getAuthority).toList();
    }

    @Test
    void validToken_setsAuthenticationWithPrefixedRoles() throws Exception {
        MockFilterChain chain = run(filter(""), bearer(token(signingKey, inOneHour(), List.of("ADMIN", "ROLE_BUSINESS"))));

        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        assertThat(auth).isNotNull();
        assertThat(auth.getName()).isEqualTo("user-1");
        assertThat(authorities(auth)).containsExactlyInAnyOrder("ROLE_ADMIN", "ROLE_BUSINESS");
        assertThat(chain.getRequest()).isNotNull();
    }

    @Test
    void validTokenWithoutRolesClaim_authenticatesWithNoAuthorities() throws Exception {
        run(filter(""), bearer(token(signingKey, inOneHour(), null)));

        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        assertThat(auth).isNotNull();
        assertThat(auth.getAuthorities()).isEmpty();
    }

    @Test
    void wrongSignature_isNotAuthenticatedButChainContinues() throws Exception {
        SecretKey other = Keys.hmacShaKeyFor("another-secret-another-secret-0123456789".getBytes(StandardCharsets.UTF_8));

        MockFilterChain chain = run(filter(""), bearer(token(other, inOneHour(), List.of("ADMIN"))));

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
        assertThat(chain.getRequest()).isNotNull();
    }

    @Test
    void expiredToken_isNotAuthenticated() throws Exception {
        run(filter(""), bearer(token(signingKey, new Date(System.currentTimeMillis() - 60_000L), List.of("ADMIN"))));

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
    }

    @Test
    void malformedToken_isNotAuthenticated() throws Exception {
        run(filter(""), bearer("not-a-jwt"));

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
    }

    @Test
    void emptyBearerToken_isNotAuthenticated() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/x");
        request.addHeader("Authorization", "Bearer ");

        run(filter(""), request);

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
    }

    @Test
    void missingAuthorizationHeader_isNotAuthenticated() throws Exception {
        MockFilterChain chain = run(filter(""), new MockHttpServletRequest("GET", "/x"));

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
        assertThat(chain.getRequest()).isNotNull();
    }

    @Test
    void nonBearerScheme_isNotAuthenticated() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/x");
        request.addHeader("Authorization", "Basic dXNlcjpwYXNz");

        run(filter(""), request);

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
    }

    @Test
    void correctInternalKey_authenticatesAsInternalService() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/x");
        request.addHeader(JwtAuthenticationFilter.INTERNAL_API_KEY_HEADER, INTERNAL_KEY);

        run(filter(INTERNAL_KEY), request);

        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        assertThat(auth).isNotNull();
        assertThat(auth.getName()).isEqualTo("internal-service");
        assertThat(authorities(auth)).containsExactly("ROLE_INTERNAL");
    }

    @Test
    void wrongInternalKey_isNotAuthenticated() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/x");
        request.addHeader(JwtAuthenticationFilter.INTERNAL_API_KEY_HEADER, "wrong-key");

        run(filter(INTERNAL_KEY), request);

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
    }

    @Test
    void configuredKeyButEmptyHeader_isNotAuthenticated() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/x");
        request.addHeader(JwtAuthenticationFilter.INTERNAL_API_KEY_HEADER, "");

        run(filter(INTERNAL_KEY), request);

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
    }

    @Test
    void emptyConfiguredKey_withEmptyHeader_isNotInternal() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/x");
        request.addHeader(JwtAuthenticationFilter.INTERNAL_API_KEY_HEADER, "");

        run(filter(""), request);

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
    }

    @Test
    void emptyConfiguredKey_withMissingHeader_isNotInternal() throws Exception {
        run(filter(""), new MockHttpServletRequest("GET", "/x"));

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
    }

    @Test
    void emptyConfiguredKey_withAnyHeaderValue_isNotInternal() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/x");
        request.addHeader(JwtAuthenticationFilter.INTERNAL_API_KEY_HEADER, "anything");

        run(filter(""), request);

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
    }

    @Test
    void existingAuthentication_isNotOverwritten() throws Exception {
        var existing = new UsernamePasswordAuthenticationToken("already", null, List.of());
        SecurityContextHolder.getContext().setAuthentication(existing);

        run(filter(""), bearer(token(signingKey, inOneHour(), List.of("ADMIN"))));

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isSameAs(existing);
    }

    @Test
    void displayNameClaim_isExposedAsRequestAttribute() throws Exception {
        String jwt = Jwts.builder().subject("user-1").expiration(inOneHour())
                .claim("display_name", "Nguyen Van A").claim("roles", List.of("ADMIN"))
                .signWith(signingKey).compact();
        MockHttpServletRequest request = bearer(jwt);

        run(filter(""), request);

        assertThat(request.getAttribute(JwtAuthenticationFilter.DISPLAY_NAME_ATTRIBUTE)).isEqualTo("Nguyen Van A");
    }

    @Test
    void invalidToken_doesNotExposeDisplayName() throws Exception {
        SecretKey other = Keys.hmacShaKeyFor("another-secret-another-secret-0123456789".getBytes(StandardCharsets.UTF_8));
        String jwt = Jwts.builder().subject("user-1").expiration(inOneHour())
                .claim("display_name", "Hacker").signWith(other).compact();
        MockHttpServletRequest request = bearer(jwt);

        run(filter(""), request);

        assertThat(request.getAttribute(JwtAuthenticationFilter.DISPLAY_NAME_ATTRIBUTE)).isNull();
    }
}
