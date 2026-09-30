package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.ShipmentUnit;

import java.util.List;

/**
 * Doanh nghiệp huỷ phần kiện còn lại của một đơn đã giao được một phần, và sau
 * khi huỷ mọi kiện đều đã chốt (giao / huỷ / hoàn). Không có sự kiện tài xế nào
 * tới nữa nên tất toán phần đã giao phải chạy ngay tại đây — xem
 * {@code FleetEventListener#onRemainderCancelled}. Phát đồng bộ trong transaction
 * của {@code OrderServiceImpl#cancelOrder}, trước khi lưu đơn.
 */
public record OrderRemainderCancelledEvent(Order order, List<ShipmentUnit> units) {
}
