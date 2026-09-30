package iuh.fit.se.fleetservice.config;

import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration
public class WebMvcConfig implements WebMvcConfigurer {

    @Override
    public void addCorsMappings(CorsRegistry registry) {
        // Trình duyệt không còn gọi thẳng fleet-service: admin-web đi qua rewrite
        // của Next sang gateway, driver app và simulator cũng qua gateway, và
        // cổng 8082 đã đóng trong docker-compose. Danh sách này chỉ còn tác dụng
        // khi ai đó chạy fleet-service lẻ ngoài docker để debug.
        registry.addMapping("/**")
                .allowedOrigins(
                        "http://localhost:3000", // Next.js UI chạy lẻ
                        "http://localhost:9090", // Driver app chạy bản web (expo start --web)
                        "http://localhost:9091"  // Driver simulator UI
                )
                .allowedMethods("GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS")
                .allowedHeaders("*")
                .allowCredentials(true);
    }
}
