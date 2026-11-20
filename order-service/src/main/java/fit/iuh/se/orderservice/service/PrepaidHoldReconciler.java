package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.HttpClients;
import fit.iuh.se.orderservice.config.PrepaidHoldProperties;
import fit.iuh.se.orderservice.entities.PrepaidHoldIntent;
import fit.iuh.se.orderservice.repositories.PrepaidHoldIntentRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.ClientHttpRequestFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.client.*;

import java.math.BigDecimal;
import java.time.Duration;
import java.util.Map;
import java.util.UUID;

@Slf4j
@Service
@RequiredArgsConstructor
public class PrepaidHoldReconciler {
    private final OrderCreationState state;
    private final PrepaidHoldIntentRepository intents;
    private final PrepaidHoldProperties properties;
    private final RestTemplate restTemplate;
    @Value("${payment-service.url:http://localhost:8084}")
    private String paymentUrl;

    public record PaymentResult(UUID operationId, UUID orderId, String status, BigDecimal amount,
                                Long transactionId, String failureCode, String failureMessage) { }

    @Scheduled(fixedDelayString = "${order.prepaid-hold.retry-interval-ms:30000}")
    public void reconcile() {
        if (!properties.isEnabled()) return;
        for (UUID id : intents.findDueIds(properties.getBatchSize())) attempt(id);
    }

    // Dựng một lần: mỗi HttpClient của JDK giữ pool kết nối riêng, không nên tạo mới mỗi lần thử.
    private volatile ClientHttpRequestFactory requestFactory;

    private ClientHttpRequestFactory requestFactory() {
        ClientHttpRequestFactory factory = requestFactory;
        if (factory == null) {
            Duration timeout = Duration.ofMillis(properties.getRequestTimeoutMs());
            factory = HttpClients.requestFactory(timeout, timeout);
            requestFactory = factory;
        }
        return factory;
    }

    public void attempt(UUID id) {
        try {
            PrepaidHoldIntent claim = state.claim(id);
            if (claim == null) return;
            PaymentResult response;
            try {
                RestTemplate client = new RestTemplate(requestFactory());
                client.setInterceptors(restTemplate.getInterceptors());
                response = client.postForObject(paymentUrl + "/api/v1/payments/internal/prepaid-holds", Map.of(
                        "operationId", claim.getOperationId(), "orderId", claim.getOrderId(),
                        "orderCode", claim.getOrderCode(), "ownerUserId", claim.getOwnerUserId(),
                        "amount", claim.getAmount()), PaymentResult.class);
            } catch (HttpStatusCodeException exception) {
                boolean retryable = exception.getStatusCode().is5xxServerError();
                state.failed(claim, "PAYMENT_HTTP_" + exception.getStatusCode().value(),
                        "Payment service rejected or could not process the hold", retryable, retryable ? 503 : 409);
                return;
            } catch (RestClientException exception) {
                state.failed(claim, "PAYMENT_UNAVAILABLE", "Payment outcome is not yet confirmed", true, 503);
                return;
            }
            if (response == null || !claim.getOperationId().equals(response.operationId())
                    || !claim.getOrderId().equals(response.orderId()) || response.amount() == null
                    || claim.getAmount().compareTo(response.amount()) != 0) {
                state.failed(claim, "PAYMENT_INVALID_RESPONSE", "Payment returned an invalid hold identity", true, 503);
            } else if ("SUCCEEDED".equals(response.status()) && response.transactionId() != null) {
                state.succeeded(claim, response.transactionId());
            } else if ("FAILED_TERMINAL".equals(response.status())) {
                state.failed(claim, response.failureCode() == null ? "PAYMENT_REJECTED" : response.failureCode(),
                        response.failureMessage() == null ? "Payment hold rejected" : response.failureMessage(), false, 409);
            } else {
                state.failed(claim, "PAYMENT_UNRESOLVED", "Payment has not returned a terminal result", true, 503);
            }
        } catch (Exception failure) {
            // A local finalization failure must leave the lease recoverable. Never
            // turn a successfully committed remote hold into a fabricated rejection.
            log.error("Prepaid hold {} requires reconciliation", id, failure);
        }
    }
}
