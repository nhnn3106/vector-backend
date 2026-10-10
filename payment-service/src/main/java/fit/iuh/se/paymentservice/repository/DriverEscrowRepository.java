package fit.iuh.se.paymentservice.repository;

import fit.iuh.se.paymentservice.entity.DriverEscrow;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;

public interface DriverEscrowRepository extends JpaRepository<DriverEscrow, Long> {

    @Modifying
    @Query(value = """
            INSERT INTO driver_escrows
                (order_id, driver_user_id, order_code, held_amount, released_amount,
                 created_at, updated_at, version)
            VALUES (:orderId, :driverUserId, :orderCode, 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 0)
            ON CONFLICT (order_id, driver_user_id) DO NOTHING
            """, nativeQuery = true)
    int insertIfAbsent(@Param("orderId") String orderId,
                       @Param("driverUserId") String driverUserId,
                       @Param("orderCode") String orderCode);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select e from DriverEscrow e where e.orderId = :orderId and e.driverUserId = :driverUserId")
    Optional<DriverEscrow> findForUpdate(@Param("orderId") String orderId,
                                         @Param("driverUserId") String driverUserId);

    Optional<DriverEscrow> findByOrderIdAndDriverUserId(String orderId, String driverUserId);

    /**
     * Ví có hold_balance lệch khỏi (ký quỹ còn lại + lệnh rút đang chờ). Lệch
     * dương = tiền bị giữ không thuộc đơn/lệnh nào; lệch âm = đơn hoặc lệnh rút
     * đang "nợ" tiền giữ (thường do bị lấy nhầm trước khi có sổ ký quỹ).
     */
    @Query(value = """
            SELECT w.user_id AS "userId",
                   w.hold_balance AS "holdBalance",
                   COALESCE(e.escrow, 0) AS "escrowAvailable",
                   COALESCE(r.pending, 0) AS "pendingWithdrawals",
                   w.hold_balance - COALESCE(e.escrow, 0) - COALESCE(r.pending, 0) AS "difference"
            FROM wallets w
            LEFT JOIN (SELECT driver_user_id, SUM(held_amount - released_amount) AS escrow
                       FROM driver_escrows GROUP BY driver_user_id) e ON e.driver_user_id = w.user_id
            LEFT JOIN (SELECT user_id, SUM(amount) AS pending
                       FROM withdrawal_requests WHERE status = 'PENDING' GROUP BY user_id) r ON r.user_id = w.user_id
            WHERE w.hold_balance <> COALESCE(e.escrow, 0) + COALESCE(r.pending, 0)
            ORDER BY ABS(w.hold_balance - COALESCE(e.escrow, 0) - COALESCE(r.pending, 0)) DESC
            """, nativeQuery = true)
    List<Map<String, Object>> findHoldBalanceMismatches();

    @Query("select e from DriverEscrow e where e.heldAmount > e.releasedAmount and e.updatedAt < :before order by e.updatedAt")
    List<DriverEscrow> findOpenSince(@Param("before") LocalDateTime before);

    /** Tổng ký quỹ tiền hàng tài xế đang bị giữ (chưa hoàn/chuyển). */
    @Query("select coalesce(sum(e.heldAmount - e.releasedAmount), 0) from DriverEscrow e")
    java.math.BigDecimal sumOutstanding();
}
