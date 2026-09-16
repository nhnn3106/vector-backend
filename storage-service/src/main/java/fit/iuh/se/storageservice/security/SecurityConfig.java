package fit.iuh.se.storageservice.security;

import jakarta.servlet.http.HttpServletResponse;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.MediaType;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;

/**
 * Mọi endpoint đều yêu cầu xác thực, trừ danh sách dưới đây.
 *
 * Service này không tự phát hành token: token do iam-service ký bằng
 * {@code JWT_SECRET} dùng chung, xem {@link JwtAuthenticationFilter}.
 */
@Configuration
@EnableWebSecurity
public class SecurityConfig {

    private static final String UNAUTHORIZED_BODY =
            "{\"message\":\"Yêu cầu chưa được xác thực.\"}";

    /**
     * Tài liệu API và health check phải mở để còn kiểm tra được service.
     *
     * {@code /v1/upload/registration/**} mở vì người đăng ký doanh nghiệp chưa
     * có tài khoản, nên không thể có token. Chỉ mở đúng nhánh đó — endpoint bên
     * dưới ép sẵn thư mục và loại tệp, xem
     * {@code UploadController#getRegistrationBusinessLicensePresignedUrl}.
     * Đừng mở rộng thành {@code /v1/upload/**}: những nhánh còn lại nhận
     * {@code driverId} từ client và phải có token.
     */
    private static final String[] PUBLIC_PATHS = {
            "/v1/upload/registration/**",
            "/v3/api-docs/**",
            "/swagger-ui/**",
            "/swagger-ui.html",
            "/actuator/**",
            "/error",
    };

    private final JwtAuthenticationFilter jwtAuthenticationFilter;

    public SecurityConfig(JwtAuthenticationFilter jwtAuthenticationFilter) {
        this.jwtAuthenticationFilter = jwtAuthenticationFilter;
    }

    @Bean
    public SecurityFilterChain securityFilterChain(HttpSecurity http) throws Exception {
        http
                .csrf(AbstractHttpConfigurer::disable)
                // Giữ nguyên cấu hình CORS khai báo trong WebMvcConfig.
                .cors(Customizer.withDefaults())
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(auth -> auth
                        .requestMatchers(PUBLIC_PATHS).permitAll()
                        .anyRequest().authenticated())
                // Mặc định Spring Security trả 403 cho khách vãng lai; API cần 401
                // để client biết là phải đăng nhập lại chứ không phải thiếu quyền.
                .exceptionHandling(handling -> handling
                        .authenticationEntryPoint((request, response, exception) -> {
                            response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
                            response.setContentType(MediaType.APPLICATION_JSON_VALUE);
                            response.setCharacterEncoding("UTF-8");
                            response.getWriter().write(UNAUTHORIZED_BODY);
                        }))
                .addFilterBefore(jwtAuthenticationFilter, UsernamePasswordAuthenticationFilter.class);

        return http.build();
    }
}
