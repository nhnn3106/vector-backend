package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.response.WalletStatementSection;
import fit.iuh.se.orderservice.exception.PricingUnavailableException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestTemplate;

import java.time.Instant;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Hỏi payment-service phần "đối soát ví" của bảng kê. RestTemplate bean đã tự
 * gắn khoá nội bộ (xem RestTemplateConfig), payment-service chỉ nhận lời gọi
 * nội bộ cho endpoint này.
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class WalletStatementClient {

    private final RestTemplate restTemplate;

    @Value("${payment-service.url:http://localhost:8084}")
    private String paymentServiceBaseUrl;

    public WalletStatementSection fetch(UUID ownerUserId, Instant from, Instant to, Collection<UUID> orderIds) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("userId", ownerUserId.toString());
        body.put("from", from.toString());
        body.put("to", to.toString());
        body.put("orderIds", orderIds.stream().map(UUID::toString).toList());
        try {
            WalletStatementSection section = restTemplate.postForObject(
                    paymentServiceBaseUrl + "/api/v1/payments/internal/wallet-statements",
                    body, WalletStatementSection.class);
            if (section == null) {
                throw new PricingUnavailableException("Payment-service trả về bảng kê ví rỗng.");
            }
            if (section.getMovements() == null) section.setMovements(List.of());
            if (section.getCategories() == null) section.setCategories(List.of());
            if (section.getOrderLedger() == null) section.setOrderLedger(Map.of());
            return section;
        } catch (RestClientException ex) {
            // Bảng kê là chứng từ tiền: thiếu phần ví thì không trả nửa vời.
            log.warn("Không lấy được bảng kê ví của {} từ payment-service: {}", ownerUserId, ex.getMessage());
            throw new PricingUnavailableException("Chưa lấy được số liệu ví, vui lòng thử lại sau.", ex);
        }
    }
}
