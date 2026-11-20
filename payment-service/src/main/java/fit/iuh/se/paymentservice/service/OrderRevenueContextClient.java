package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.client.OrderGateway;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClientException;

import java.util.*;

/**
 * Hỏi order-service doanh nghiệp / phương thức thanh toán / loại dịch vụ của
 * các đơn đã tất toán trước khi có sổ doanh thu (bút toán ví chỉ có mã đơn).
 * Gọi qua OrderGateway (breaker + retry).
 */
@Component
@RequiredArgsConstructor
public class OrderRevenueContextClient {

    private static final int BATCH = 500;

    private final OrderGateway orderGateway;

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
                rows = orderGateway.revenueContext(batch);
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
