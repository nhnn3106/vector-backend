package fit.iuh.se.orderservice.client;

import fit.iuh.se.orderservice.config.HttpClients;
import fit.iuh.se.orderservice.dto.response.WalletStatementSection;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import io.github.resilience4j.retry.Retry;
import io.github.resilience4j.retry.RetryRegistry;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.time.Duration;
import java.util.Collection;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;

/**
 * Cổng gọi payment-service.
 *
 * <p><b>Lời gọi ghi tiền</b> ({@link #release}, {@link #holdEscrow}, {@link #refundEscrow},
 * {@link #prepaidHold}) <b>chỉ có circuit breaker, không retry</b>: payment-service không
 * có khoá chống trùng cho {@code /payments/release}, nên gọi lại sau timeout có thể ghi
 * tiền hai lần. Chỗ nào cần thử lại (vd. {@code DriverEscrowService.postWithRetry},
 * listener tự retry/DLQ) thì tự lo ở chỗ gọi.
 *
 * <p>Lời gọi đọc ({@link #businessBalance}, {@link #walletStatements}) thì retry được.
 * URL, query và khoá nội bộ giữ y như khi chỗ gọi tự ghép; khoá nội bộ do RestTemplate
 * gắn (xem RestTemplateConfig).
 */
@Component
public class PaymentGateway {

    private final RestTemplate restTemplate;
    private final String paymentServiceUrl;
    private final CircuitBreaker breaker;
    private final Retry retry;
    private final Map<Long, RestTemplate> timeoutTemplates = new ConcurrentHashMap<>();

    public PaymentGateway(
            RestTemplate restTemplate,
            @Value("${payment-service.url:http://localhost:8084}") String paymentServiceUrl,
            CircuitBreakerRegistry breakers,
            RetryRegistry retries) {
        this.restTemplate = restTemplate;
        this.paymentServiceUrl = paymentServiceUrl;
        this.breaker = breakers.circuitBreaker(ResilienceConfig.PAYMENT);
        this.retry = retries.retry(ResilienceConfig.PAYMENT);
    }

    /** POST giải ngân/hoàn tiền giữ của doanh nghiệp ({@code action} = SETTLE hoặc REFUND). Không retry. */
    public ResponseEntity<String> release(
            String walletUserId, BigDecimal amount, String action, UUID orderId, String orderCode) {
        String url = paymentServiceUrl + "/api/v1/payments/release?userId=" + walletUserId
                + "&amount=" + amount + "&action=" + action
                + "&orderId=" + orderId + "&orderCode=" + orderCode;
        return post(url);
    }

    /** GET số dư ví doanh nghiệp. */
    public ResponseEntity<Map> businessBalance(UUID customerId) {
        return Resilient.call(breaker, retry, () -> restTemplate.getForEntity(
                paymentServiceUrl + "/api/v1/payments/business-balance?userId=" + customerId, Map.class));
    }

    /** POST giữ ký quỹ tài xế (holdKey khác null thì payment chống trùng theo khoá đó). Không retry. */
    public ResponseEntity<String> holdEscrow(
            UUID driverId, UUID orderId, String orderCode, BigDecimal amount, String holdKey) {
        String url = paymentServiceUrl + "/api/v1/payments/driver-escrow/hold"
                + "?driverId=" + driverId
                + "&orderId=" + orderId
                + "&orderCode=" + orderCode
                + "&amount=" + amount
                + "&holdKey=" + holdKey;
        return post(url);
    }

    /**
     * POST hoàn ký quỹ tài xế. {@code shipmentUnitIds} rỗng/null = không giới hạn theo kiện.
     * Không retry ở đây (chỗ gọi có vòng retry tay).
     */
    public ResponseEntity<String> refundEscrow(
            UUID driverId, UUID orderId, String orderCode, String paymentMethod, BigDecimal amount,
            Collection<UUID> shipmentUnitIds) {
        String url = paymentServiceUrl + "/api/v1/payments/driver-escrow/refund"
                + "?driverId=" + driverId
                + "&orderId=" + orderId
                + "&orderCode=" + orderCode
                + "&paymentMethod=" + paymentMethod
                + "&amount=" + amount
                + (shipmentUnitIds == null || shipmentUnitIds.isEmpty() ? ""
                        : "&shipmentUnitIds=" + shipmentUnitIds.stream().map(UUID::toString)
                                .collect(Collectors.joining(",")));
        return post(url);
    }

    /** POST đối soát ví cho bảng kê. Chỉ đọc nên retry được. */
    public WalletStatementSection walletStatements(Map<String, Object> body) {
        return Resilient.call(breaker, retry, () -> restTemplate.postForObject(
                paymentServiceUrl + "/api/v1/payments/internal/wallet-statements",
                body, WalletStatementSection.class));
    }

    /**
     * POST giữ tiền PREPAID. Không retry (job {@code PrepaidHoldReconciler} tự chạy lại sau 30s).
     * Dùng RestTemplate riêng theo timeout cấu hình, chung interceptor khoá nội bộ.
     */
    public <T> T prepaidHold(Map<String, Object> body, Duration timeout, Class<T> type) {
        RestTemplate client = timeoutTemplates.computeIfAbsent(timeout.toMillis(), ms -> {
            RestTemplate template = new RestTemplate(HttpClients.requestFactory(timeout, timeout));
            template.setInterceptors(restTemplate.getInterceptors());
            return template;
        });
        return Resilient.call(breaker, null, () -> client.postForObject(
                paymentServiceUrl + "/api/v1/payments/internal/prepaid-holds", body, type));
    }

    private ResponseEntity<String> post(String url) {
        return Resilient.call(breaker, null, () -> restTemplate.postForEntity(url, null, String.class));
    }
}
