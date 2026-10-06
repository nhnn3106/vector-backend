package fit.iuh.se.iamservice.controller;

import fit.iuh.se.iamservice.config.SecurityConfig;
import fit.iuh.se.iamservice.dto.request.AdminAccountLockRequest;
import fit.iuh.se.iamservice.dto.response.AdminUserDetailResponse;
import fit.iuh.se.iamservice.dto.response.AdminUserSummaryResponse;
import fit.iuh.se.iamservice.exception.AdminUserExceptionHandler;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.security.CustomUserDetailsService;
import fit.iuh.se.iamservice.security.JwtAuthenticationFilter;
import fit.iuh.se.iamservice.security.JwtTokenProvider;
import fit.iuh.se.iamservice.service.AdminUserService;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.data.domain.PageImpl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.context.ContextConfiguration;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.server.ResponseStatusException;

import java.nio.charset.StandardCharsets;
import java.util.Date;
import java.util.List;
import java.util.UUID;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@WebMvcTest(AdminUserController.class)
@ContextConfiguration(classes = {
        AdminUserController.class, AdminUserExceptionHandler.class, SecurityConfig.class,
        JwtAuthenticationFilter.class, JwtTokenProvider.class, CustomUserDetailsService.class
})
@TestPropertySource(properties = {
        "app.jwt.secret=admin-users-test-secret-at-least-32-bytes-long",
        "app.jwt.expiration-ms=3600000"
})
class AdminUserControllerTest {
    private static final String SECRET = "admin-users-test-secret-at-least-32-bytes-long";
    private final UUID adminId = UUID.randomUUID();
    private final UUID targetId = UUID.randomUUID();

    @Autowired
    private MockMvc mvc;
    @MockitoBean
    private AdminUserService adminUserService;
    @MockitoBean
    private UserRepository userRepository;

    @Test
    void onlySuperAdminsCanListAccounts() throws Exception {
        mvc.perform(get("/v1/admin/users")).andExpect(status().isForbidden());
        mvc.perform(get("/v1/admin/users").header("Authorization", "Bearer " + token(adminId, "DISPATCHER")))
                .andExpect(status().isForbidden());
        mvc.perform(get("/v1/admin/users").header("Authorization", "Bearer " + token(adminId, "BUSINESS")))
                .andExpect(status().isForbidden());
        verifyNoInteractions(adminUserService);
    }

    @Test
    void listPassesFiltersAndCapsThePageSize() throws Exception {
        when(adminUserService.searchUsers(any(), any(), any(), any(), any()))
                .thenReturn(new PageImpl<>(List.of(AdminUserSummaryResponse.builder().id(targetId).build())));

        mvc.perform(get("/v1/admin/users")
                        .param("q", "Vector").param("role", "DRIVER").param("status", "LOCKED")
                        .param("kycStatus", "APPROVED").param("size", "1000")
                        .header("Authorization", "Bearer " + token(adminId, "SUPER_ADMIN")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content[0].id").value(targetId.toString()));

        verify(adminUserService).searchUsers(eq("Vector"),
                eq(List.of(fit.iuh.se.iamservice.enums.RoleType.DRIVER)),
                eq(fit.iuh.se.iamservice.enums.AdminAccountStatus.LOCKED),
                eq(fit.iuh.se.iamservice.model.VerifyStatus.APPROVED),
                argThat(pageable -> pageable.getPageSize() == 100));
    }

    @Test
    void invalidFilterValuesAreABadRequest() throws Exception {
        mvc.perform(get("/v1/admin/users").param("role", "HACKER")
                        .header("Authorization", "Bearer " + token(adminId, "SUPER_ADMIN")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("Tham số không hợp lệ: role"));
    }

    @Test
    void lockPassesTheCallerAsTheActingAdmin() throws Exception {
        when(adminUserService.lockUser(eq(targetId), any(AdminAccountLockRequest.class), eq(adminId)))
                .thenReturn(AdminUserDetailResponse.builder()
                        .account(AdminUserSummaryResponse.builder().id(targetId).accountStatus("LOCKED").build())
                        .build());

        mvc.perform(post("/v1/admin/users/{id}/lock", targetId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reason\":\"Gian lận\"}")
                        .header("Authorization", "Bearer " + token(adminId, "SUPER_ADMIN")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.account.accountStatus").value("LOCKED"));
    }

    @Test
    void businessRuleErrorsComeBackAsVietnameseMessages() throws Exception {
        when(adminUserService.lockUser(eq(targetId), any(), eq(adminId)))
                .thenThrow(new ResponseStatusException(HttpStatus.FORBIDDEN, "Không thể khoá tài khoản quản trị viên (SUPER_ADMIN)."));

        mvc.perform(post("/v1/admin/users/{id}/lock", targetId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reason\":\"x\"}")
                        .header("Authorization", "Bearer " + token(adminId, "SUPER_ADMIN")))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.status").value(403))
                .andExpect(jsonPath("$.message").value("Không thể khoá tài khoản quản trị viên (SUPER_ADMIN)."));
    }

    private String token(UUID callerId, String role) {
        return Jwts.builder().subject(callerId.toString()).claim("roles", List.of(role))
                .expiration(new Date(System.currentTimeMillis() + 60_000))
                .signWith(Keys.hmacShaKeyFor(SECRET.getBytes(StandardCharsets.UTF_8))).compact();
    }
}
