package fit.iuh.se.iamservice.controller;

import fit.iuh.se.iamservice.config.SecurityConfig;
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

import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Khong dat app.driver-simulator.enabled/app.internal-api-key => phai giu
 * hanh vi mac dinh (tat) dung nhu se xay ra o moi truong that ngoai dev,
 * tranh lap lai loi @Profile("dev") khong co tac dung da gap trong
 * payment-service (xem AuthController.issueSimulatorToken).
 */
@WebMvcTest(AuthController.class)
@ContextConfiguration(classes = {
        AuthController.class, SecurityConfig.class, JwtAuthenticationFilter.class,
        JwtTokenProvider.class, CustomUserDetailsService.class
})
@TestPropertySource(properties = {
        "app.jwt.secret=simulator-test-secret-at-least-32-bytes-long",
        "app.jwt.expiration-ms=3600000"
})
class AuthControllerSimulatorTokenDisabledTest {

    @Autowired
    private MockMvc mvc;
    @MockitoBean
    private AuthService authService;
    @MockitoBean
    private UserRepository userRepository;

    @Test
    void returnsNotFoundWhenFlagIsOffEvenWithCorrectKey() throws Exception {
        mvc.perform(post("/v1/auth/simulator-token")
                        .header("X-Internal-Api-Key", "anything")
                        .contentType("application/json")
                        .content("{\"username\":\"driver01@vector.test\"}"))
                .andExpect(status().isNotFound());
        verifyNoInteractions(authService);
    }
}
