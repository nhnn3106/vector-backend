package fit.iuh.se.orderservice.config;

import fit.iuh.se.orderservice.security.JwtAuthenticationFilter;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.util.StringUtils;
import org.springframework.web.client.RestTemplate;

import java.time.Duration;

@Configuration
public class RestTemplateConfig {

    /**
     * Đính khoá nội bộ vào mọi lời gọi đi ra, thay vì gắn tay ở từng chỗ gọi.
     *
     * order-service chỉ gọi payment-service và ai-routing-service; cả hai đều
     * là service nội bộ nên gắn ở tầng bean là đủ và không rò ra ngoài.
     */
    @Bean
    public RestTemplate restTemplate(
            @Value("${app.internal-api-key:}") String internalApiKey,
            @Value("${app.http.connect-timeout-ms:2000}") long connectTimeoutMs,
            @Value("${app.http.read-timeout-ms:10000}") long readTimeoutMs) {
        // Read 10s vì bean này còn gọi cả POST tiền tệ của payment (release, escrow hold).
        RestTemplate restTemplate = new RestTemplate(HttpClients.requestFactory(
                Duration.ofMillis(connectTimeoutMs), Duration.ofMillis(readTimeoutMs)));
        if (StringUtils.hasText(internalApiKey)) {
            restTemplate.getInterceptors().add((request, body, execution) -> {
                request.getHeaders().add(JwtAuthenticationFilter.INTERNAL_API_KEY_HEADER, internalApiKey);
                return execution.execute(request, body);
            });
        }
        return restTemplate;
    }
}
