package fit.iuh.se.orderservice.security;

import jakarta.servlet.http.HttpServletResponse;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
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

    /** Tài liệu API và health check phải mở để còn kiểm tra được service. */
    private static final String[] PUBLIC_PATHS = {
            "/v3/api-docs/**",
            "/swagger-ui/**",
            "/swagger-ui.html",
            "/actuator/**",
            "/error",
    };

    /** Trang theo dõi đơn công khai cho người nhận (không đăng nhập). */
    static final String PUBLIC_TRACKING_PATH = "/api/v1/orders/track/*";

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
                        // SockJS phai goi /info truoc khi client gui STOMP CONNECT
                        // (frame nay moi chua JWT). WebSocketAuthInterceptor van
                        // bat buoc va xac minh JWT cho CONNECT/SUBSCRIBE.
                        .requestMatchers("/ws/orders/**").permitAll()
                        // Link theo dõi cho người nhận: đúng một đoạn token sau /track/,
                        // chỉ GET. Token ngẫu nhiên 128 bit, xem OrderTrackingService.
                        .requestMatchers(HttpMethod.GET, PUBLIC_TRACKING_PATH).permitAll()
                        // Người nhận báo thiếu kiện từ trang tra cứu (cần 4 số cuối SĐT, xem ParcelClaimService).
                        .requestMatchers(HttpMethod.POST, PUBLIC_TRACKING_PATH + "/missing-report").permitAll()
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
