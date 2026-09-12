package fit.iuh.se.iamservice.controller;

import fit.iuh.se.iamservice.config.SecurityConfig;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.dto.response.TokenResponse;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.security.CustomUserDetailsService;
import fit.iuh.se.iamservice.security.JwtAuthenticationFilter;
import fit.iuh.se.iamservice.security.JwtTokenProvider;
import fit.iuh.se.iamservice.service.AuthService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.test.context.ContextConfiguration;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Cau hinh nhu stack dev (docker-compose.yml): co bat driver-simulator.enabled
 * va co internal-api-key. Vao duoc endpoint chi khi ca hai dieu kien deu dung.
 */
@WebMvcTest(AuthController.class)
@ContextConfiguration(classes = {
        AuthController.class, SecurityConfig.class, JwtAuthenticationFilter.class,
        JwtTokenProvider.class, CustomUserDetailsService.class
})
@TestPropertySource(properties = {
        "app.jwt.secret=simulator-test-secret-at-least-32-bytes-long",
        "app.jwt.expiration-ms=3600000",
        "app.driver-simulator.enabled=true",
        "app.internal-api-key=test-internal-key"
})
class AuthControllerSimulatorTokenEnabledTest {

    @Autowired
    private MockMvc mvc;
    @MockitoBean
    private AuthService authService;
    @MockitoBean
    private UserRepository userRepository;

    @Test
    void rejectsMissingOrWrongInternalKey() throws Exception {
        mvc.perform(post("/v1/auth/simulator-token")
                        .contentType("application/json")
                        .content("{\"username\":\"driver01@vector.test\"}"))
                .andExpect(status().isNotFound());

        mvc.perform(post("/v1/auth/simulator-token")
                        .header("X-Internal-Api-Key", "wrong-key")
                        .contentType("application/json")
                        .content("{\"username\":\"driver01@vector.test\"}"))
                .andExpect(status().isNotFound());

        verifyNoInteractions(authService);
    }

    @Test
    void issuesTokenWhenFlagOnAndKeyMatches() throws Exception {
        TokenResponse tokenResponse = TokenResponse.builder()
                .accessToken("fake-access-token")
                .refreshToken(null)
                .tokenType("Bearer")
                .expiresIn(3600)
                .refreshTokenExpiresAt(0)
                .isRoleSelected(true)
                .build();
        when(authService.issueSimulatorToken(any())).thenReturn(
                AuthResponse.builder().status(200).message("Success").data(tokenResponse).build());

        mvc.perform(post("/v1/auth/simulator-token")
                        .header("X-Internal-Api-Key", "test-internal-key")
                        .contentType("application/json")
                        .content("{\"username\":\"driver01@vector.test\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.accessToken").value("fake-access-token"));

        verify(authService).issueSimulatorToken(any());
    }
}
