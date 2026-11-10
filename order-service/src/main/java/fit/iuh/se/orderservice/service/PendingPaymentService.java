package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.response.OrderResponse;
import fit.iuh.se.orderservice.entities.PrepaidHoldIntent;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.PrepaidHoldIntentStatus;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.repositories.PrepaidHoldIntentRepository;
import fit.iuh.se.orderservice.service.impl.OrderServiceImpl;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.util.UUID;

/**
 * Thao tác của doanh nghiệp trên đơn PREPAID chưa giữ được cước (ví không đủ):
 * nạp thêm rồi thanh toán lại, đổi sang COD, hoặc huỷ.
 */
@Service
@RequiredArgsConstructor
public class PendingPaymentService {
    private final OrderCreationState state;
    private final PrepaidHoldReconciler reconciler;
    private final PrepaidHoldIntentRepository intents;
    private final OrderServiceImpl orders;

    public record Outcome(int httpStatus, String message, OrderResponse order) { }

    public Outcome retry(UUID orderId, UUID owner) {
        UUID operationId = state.reopenHold(orderId, owner);
        // Gọi payment ngay để doanh nghiệp biết kết quả; lỗi mạng thì job nền thử tiếp.
        reconciler.attempt(operationId);
        OrderResponse order = orders.getOrderById(orderId);
        if (order.getStatus() == OrderStatus.CREATED) {
            return new Outcome(200, "Đã giữ cước từ ví, đơn được chuyển đi điều phối.", order);
        }
        PrepaidHoldIntent intent = intents.findByOrderId(orderId).orElse(null);
        if (intent != null && intent.getStatus() == PrepaidHoldIntentStatus.FAILED_TERMINAL) {
            throw new ConflictException("INSUFFICIENT_FUNDS".equals(intent.getLastErrorCode())
                    ? "Ví vẫn chưa đủ tiền để giữ cước " + String.format("%,.0f", order.getFinalAmount()).replace(',', '.')
                            + " đ. Vui lòng nạp thêm rồi thử lại."
                    : "Không giữ được cước: " + intent.getLastErrorMessage());
        }
        return new Outcome(202, "Đang chờ xác nhận giữ cước.", order);
    }

    public Outcome switchToCod(UUID orderId, UUID owner) {
        state.switchToCod(orderId, owner);
        return new Outcome(200, "Đã đổi sang COD, đơn được chuyển đi điều phối.", orders.getOrderById(orderId));
    }

    public Outcome cancel(UUID orderId, UUID owner) {
        state.cancelPending(orderId, owner);
        // Đọc lại trong transaction: không còn open-in-view nên không map entity đã tách khỏi session.
        return new Outcome(200, "Đã huỷ đơn.", orders.getOrderById(orderId));
    }
}
