package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.enums.OrderStatus;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface OrderRepository extends JpaRepository<Order, UUID>, JpaSpecificationExecutor<Order> {
    @EntityGraph(attributePaths = {"contact", "items"})
    Optional<Order> findById(UUID id);

    /**
     * Khoá dòng đơn tới hết transaction để huỷ đơn và các event trạng thái của
     * cùng đơn chạy nối tiếp (không ghi đè lẫn nhau). Gọi TRƯỚC lần đọc đơn đầu
     * tiên trong transaction. NO KEY UPDATE để insert có khoá ngoại tới orders
     * ở transaction khác không bị chặn.
     */
    @Query(value = LOCK_FOR_STATUS_CHANGE_SQL, nativeQuery = true)
    List<String> lockForStatusChange(@Param("id") UUID id);

    String LOCK_FOR_STATUS_CHANGE_SQL = "SELECT CAST(id AS varchar) FROM orders WHERE id = :id FOR NO KEY UPDATE";

    @EntityGraph(attributePaths = {"contact", "items"})
    Optional<Order> findByOrderCode(String orderCode);

    Page<Order> findByCustomerId(UUID customerId, Pageable pageable);

    Page<Order> findByStatus(OrderStatus status, Pageable pageable);

    boolean existsByOrderCode(String orderCode);

    /** Nguồn dữ liệu cho báo cáo doanh nghiệp: mọi đơn của một chủ doanh nghiệp tạo trong [from, to). */
    @EntityGraph(attributePaths = {"contact", "items"})
    List<Order> findByCustomerIdAndCreatedAtGreaterThanEqualAndCreatedAtLessThan(
            UUID customerId, LocalDateTime from, LocalDateTime to);

    /**
     * Mỗi doanh nghiệp từng đặt đơn cùng số đơn đã giao xong kể từ {@code since}
     * (kể cả doanh nghiệp đang có 0 đơn — để hạ hạng được). Đơn giao trước khi
     * có cột delivered_at thì lấy updated_at làm mốc. Một doanh nghiệp chỉ có
     * một chủ (createOrder bắt customerId = chủ) nên nhóm thêm theo customerId
     * không tách doanh nghiệp ra nhiều dòng.
     * Mỗi dòng: [enterpriseId, ownerUserId, deliveredCount].
     */
    @Query("""
            select o.enterpriseId, o.customerId,
                   sum(case when o.status = fit.iuh.se.orderservice.enums.OrderStatus.DELIVERED
                             and coalesce(o.deliveredAt, o.updatedAt) >= :since then 1 else 0 end)
            from Order o
            where o.enterpriseId is not null
            group by o.enterpriseId, o.customerId
            """)
    List<Object[]> countDeliveredOrdersByEnterpriseSince(@Param("since") LocalDateTime since);

    /**
     * Đơn PREPAID đã chốt (giao/hoàn xong) mà tiền giữ vẫn HELD, không đổi gì từ
     * trước {@code before}: lời giải ngân lúc chốt đơn đã hỏng. Xem
     * {@code PrepaidSettlementReconciler}.
     */
    @Query("""
            select o.id from Order o
            where o.paymentMethod = 'PREPAID' and o.paymentStatus = 'HELD'
              and o.status in :statuses and o.updatedAt < :before
            order by o.updatedAt
            """)
    List<UUID> findHeldPrepaidOrderIds(@Param("statuses") List<OrderStatus> statuses,
                                       @Param("before") LocalDateTime before, Pageable pageable);
}
