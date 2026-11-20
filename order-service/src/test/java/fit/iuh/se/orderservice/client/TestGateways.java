package fit.iuh.se.orderservice.client;

import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import io.github.resilience4j.retry.RetryRegistry;
import org.springframework.web.client.RestTemplate;

import java.time.Duration;

/** Dựng gateway dùng RestTemplate giả cho test đơn vị (breaker mặc định theo plan, retry chờ 1ms). */
public final class TestGateways {

    private TestGateways() {
    }

    public static CircuitBreakerRegistry breakers() {
        return ResilienceConfig.defaultCircuitBreakerRegistry();
    }

    public static RetryRegistry retries() {
        return ResilienceConfig.newRetryRegistry(2, Duration.ofMillis(1));
    }

    public static FleetGateway fleet(RestTemplate restTemplate, String url, String key) {
        return new FleetGateway(restTemplate, url, key, 1500, breakers(), retries());
    }

    public static PaymentGateway payment(RestTemplate restTemplate, String url) {
        return new PaymentGateway(restTemplate, url, breakers(), retries());
    }

    public static IamGateway iam(RestTemplate restTemplate, String url) {
        return new IamGateway(restTemplate, url, breakers(), retries());
    }
}
