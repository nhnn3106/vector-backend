package fit.iuh.se.paymentservice.config;

import fit.iuh.se.paymentservice.security.JwtAuthenticationFilter;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.util.StringUtils;
import org.springframework.web.client.RestTemplate;

import java.time.Duration;

@Configuration
public class RestTemplateConfig {

    /**
     * Đính khoá nội bộ vào mọi lời gọi đi ra, giống cách order-service đang làm.
     *
     * payment-service chỉ hỏi fleet-service và dispatcher-service để xác minh
     * quyền sở hữu ví và lấy thống kê tài xế; cả hai đều là service nội bộ.
     */
    @Bean
    public RestTemplate restTemplate(@Value("${app.internal-api-key:}") String internalApiKey) {
        RestTemplate restTemplate = new RestTemplate();
        // Không để một service chậm kéo theo cả luồng thanh toán treo.
        var factory = new org.springframework.http.client.SimpleClientHttpRequestFactory();
        factory.setConnectTimeout((int) Duration.ofSeconds(3).toMillis());
        factory.setReadTimeout((int) Duration.ofSeconds(5).toMillis());
        restTemplate.setRequestFactory(factory);

        if (StringUtils.hasText(internalApiKey)) {
            restTemplate.getInterceptors().add((request, body, execution) -> {
                request.getHeaders().add(JwtAuthenticationFilter.INTERNAL_API_KEY_HEADER, internalApiKey);
                return execution.execute(request, body);
            });
        }
        return restTemplate;
    }
}
