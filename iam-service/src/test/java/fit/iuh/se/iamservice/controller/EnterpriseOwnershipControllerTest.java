package fit.iuh.se.iamservice.controller;

import fit.iuh.se.iamservice.config.SecurityConfig;
import fit.iuh.se.iamservice.exception.EnterpriseOwnershipExceptionHandler;
import fit.iuh.se.iamservice.model.Enterprise;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.repository.EnterpriseRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.security.CustomUserDetailsService;
import fit.iuh.se.iamservice.security.JwtAuthenticationFilter;
import fit.iuh.se.iamservice.security.JwtTokenProvider;
import fit.iuh.se.iamservice.service.impl.EnterpriseOwnershipServiceImpl;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.test.context.ContextConfiguration;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.CannotCreateTransactionException;

import java.nio.charset.StandardCharsets;
import java.util.Date;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@WebMvcTest(EnterpriseOwnershipController.class)
@ContextConfiguration(classes = {
        EnterpriseOwnershipController.class, EnterpriseOwnershipExceptionHandler.class,
        EnterpriseOwnershipServiceImpl.class, SecurityConfig.class, JwtAuthenticationFilter.class,
        JwtTokenProvider.class, CustomUserDetailsService.class
})
@TestPropertySource(properties = {
        "app.jwt.secret=ownership-test-secret-at-least-32-bytes-long",
        "app.jwt.expiration-ms=3600000"
})
class EnterpriseOwnershipControllerTest {
    private static final String SECRET = "ownership-test-secret-at-least-32-bytes-long";
    private final UUID enterpriseId = UUID.randomUUID();
    private final UUID ownerId = UUID.randomUUID();

    @Autowired
    private MockMvc mvc;
    @MockitoBean
    private EnterpriseRepository enterpriseRepository;
    @MockitoBean
    private UserRepository userRepository;

    @Test
    void requiresBearerTokenAndIgnoresSpoofedIdentityHeaders() throws Exception {
        mvc.perform(get(path()).header("X-User-Id", ownerId)
                        .header("X-Roles", "SUPER_ADMIN").header("X-Internal-Api-Key", "fake"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.status").value(401))
                .andExpect(jsonPath("$.message").value("Authentication is required"));
        verifyNoInteractions(enterpriseRepository);
    }

    @Test
    void preservesTheExistingEntryPointForOtherProtectedIamRoutes() throws Exception {
        mvc.perform(get("/v1/admin/kyc/enterprises")).andExpect(status().isForbidden());
        verifyNoInteractions(enterpriseRepository);
    }

    @Test
    void rejectsTokenSignedWithAnotherKey() throws Exception {
        String forged = token(ownerId, "SUPER_ADMIN", "a-different-test-secret-at-least-32-bytes", 60000);
        mvc.perform(get(path()).header("Authorization", "Bearer " + forged))
                .andExpect(status().isUnauthorized());
        verifyNoInteractions(enterpriseRepository);
    }

    @Test
    void rejectsExpiredToken() throws Exception {
        mvc.perform(get(path()).header("Authorization", "Bearer " + token(ownerId, "BUSINESS", SECRET, -60000)))
                .andExpect(status().isUnauthorized());
        verifyNoInteractions(enterpriseRepository);
    }

    @Test
    void returnsVerifiedBusinessOwner() throws Exception {
        when(enterpriseRepository.findByUserId(ownerId)).thenReturn(Optional.of(enterprise()));
        mvc.perform(get(path()).header("Authorization", bearer(ownerId, "BUSINESS")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value(200))
                .andExpect(jsonPath("$.data.enterpriseId").value(enterpriseId.toString()))
                .andExpect(jsonPath("$.data.userId").value(ownerId.toString()));
    }

    @ParameterizedTest
    @ValueSource(strings = {"SUPER_ADMIN", "DISPATCHER"})
    void staffLookupReturnsEnterpriseOwner(String role) throws Exception {
        when(enterpriseRepository.findById(enterpriseId)).thenReturn(Optional.of(enterprise()));
        mvc.perform(get(path()).header("Authorization", bearer(UUID.randomUUID(), role)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.userId").value(ownerId.toString()));
    }

    @Test
    void rejectsCrossEnterpriseBusinessAccess() throws Exception {
        when(enterpriseRepository.findByUserId(ownerId)).thenReturn(Optional.of(enterprise()));
        mvc.perform(get("/v1/enterprises/" + UUID.randomUUID() + "/owner")
                        .header("Authorization", bearer(ownerId, "BUSINESS")))
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.status").value(403));
        verify(enterpriseRepository, never()).findById(any());
    }

    @Test
    void rejectsDriverRole() throws Exception {
        mvc.perform(get(path()).header("Authorization", bearer(ownerId, "DRIVER")))
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.status").value(403));
        verifyNoInteractions(enterpriseRepository);
    }

    @Test
    void rejectsMalformedEnterpriseId() throws Exception {
        mvc.perform(get("/v1/enterprises/not-a-uuid/owner")
                        .header("Authorization", bearer(ownerId, "DISPATCHER")))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.status").value(400));
        verifyNoInteractions(enterpriseRepository);
    }

    @Test
    void returnsNotFoundToAuthorizedStaff() throws Exception {
        when(enterpriseRepository.findById(enterpriseId)).thenReturn(Optional.empty());
        mvc.perform(get(path()).header("Authorization", bearer(ownerId, "DISPATCHER")))
                .andExpect(status().isNotFound()).andExpect(jsonPath("$.status").value(404));
    }

    @Test
    void missingOwnerReturnsUnavailable() throws Exception {
        Enterprise enterprise = enterprise();
        enterprise.setUser(null);
        when(enterpriseRepository.findById(enterpriseId)).thenReturn(Optional.of(enterprise));
        mvc.perform(get(path()).header("Authorization", bearer(ownerId, "DISPATCHER")))
                .andExpect(status().isServiceUnavailable()).andExpect(jsonPath("$.status").value(503));
    }

    @Test
    void databaseAndTransactionFailuresReturnSanitizedUnavailableResponse() throws Exception {
        when(enterpriseRepository.findById(enterpriseId))
                .thenThrow(new DataAccessResourceFailureException("private-database-host"))
                .thenThrow(new CannotCreateTransactionException("private-connection-details"));
        for (int attempt = 0; attempt < 2; attempt++) {
            mvc.perform(get(path()).header("Authorization", bearer(ownerId, "DISPATCHER")))
                    .andExpect(status().isServiceUnavailable())
                    .andExpect(jsonPath("$.status").value(503))
                    .andExpect(jsonPath("$.message").value("Enterprise ownership lookup is temporarily unavailable"));
        }
    }

    private String path() {
        return "/v1/enterprises/" + enterpriseId + "/owner";
    }

    private Enterprise enterprise() {
        return Enterprise.builder().id(enterpriseId).user(User.builder().id(ownerId).build()).build();
    }

    private String bearer(UUID callerId, String role) {
        return "Bearer " + token(callerId, role, SECRET, 60000);
    }

    private String token(UUID callerId, String role, String secret, long lifetimeMs) {
        return Jwts.builder().subject(callerId.toString()).claim("roles", List.of(role))
                .expiration(new Date(System.currentTimeMillis() + lifetimeMs))
                .signWith(Keys.hmacShaKeyFor(secret.getBytes(StandardCharsets.UTF_8))).compact();
    }
}
