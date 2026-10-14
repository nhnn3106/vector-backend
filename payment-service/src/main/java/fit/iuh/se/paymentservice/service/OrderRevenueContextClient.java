package fit.iuh.se.paymentservice.service;

import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpMethod;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestTemplate;

import java.util.*;

/**
 * Hỏi order-service doanh nghiệp / phương thức thanh toán / loại dịch vụ của
 * các đơn đã tất toán trước khi có sổ doanh thu (bút toán ví chỉ có mã đơn).
 * Khoá nội bộ do RestTemplateConfig tự gắn.
 */
@Component
@RequiredArgsConstructor
public class OrderRevenueContextClient {

    private static final int BATCH = 500;

    private final RestTemplate restTemplate;

    @Value("${order-service.url:http://localhost:8083}")
    private String orderServiceUrl;

    public record OrderContext(String orderId, String orderCode, String businessUserId,
                               String paymentMethod, String serviceType) {
    }

    /** Ném lỗi nếu order-service không trả lời — ghi bù thiếu thông tin đơn thì không sửa lại được. */
    public Map<String, OrderContext> fetch(Collection<String> orderIds) {
        Map<String, OrderContext> result = new HashMap<>();
        List<String> ids = new ArrayList<>(new LinkedHashSet<>(orderIds));
        for (int start = 0; start < ids.size(); start += BATCH) {
            List<String> batch = ids.subList(start, Math.min(ids.size(), start + BATCH));
            List<Map<String, Object>> rows;
            try {
                rows = restTemplate.exchange(
                        orderServiceUrl + "/api/v1/orders/internal/revenue-context",
                        HttpMethod.POST,
                        new HttpEntity<>(Map.of("orderIds", batch)),
                        new ParameterizedTypeReference<List<Map<String, Object>>>() {
                        }).getBody();
            } catch (RestClientException e) {
                throw new IllegalStateException("Không lấy được thông tin đơn từ order-service, vui lòng thử lại sau.", e);
            }
            if (rows == null) {
                throw new IllegalStateException("order-service không trả thông tin đơn.");
            }
            for (Map<String, Object> row : rows) {
                String orderId = text(row.get("orderId"));
                result.put(orderId, new OrderContext(orderId, text(row.get("orderCode")), text(row.get("businessUserId")),
                        text(row.get("paymentMethod")), text(row.get("serviceType"))));
            }
        }
        return result;
    }

    private static String text(Object value) {
        return value != null ? value.toString() : null;
    }
}
