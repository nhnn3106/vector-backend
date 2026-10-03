package fit.iuh.se.paymentservice.repository;

import fit.iuh.se.paymentservice.entity.CodSettlement;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.math.BigDecimal;
import java.util.Optional;

public interface CodSettlementRepository extends JpaRepository<CodSettlement, Long> {

    @Modifying
    @Query(value = """
            INSERT INTO cod_settlements
                (order_id, driver_user_id, fleet_driver_id, business_user_id, order_code,
                 kind, amount, state, created_at, updated_at, version)
            VALUES
                (:orderId, :driverUserId, :fleetDriverId, :businessUserId, :orderCode,
                 :kind, :amount, 'OPEN', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 0)
            ON CONFLICT (order_id, driver_user_id) DO NOTHING
            """, nativeQuery = true)
    int insertOpenIfAbsent(
            @Param("orderId") String orderId,
            @Param("driverUserId") String driverUserId,
            @Param("fleetDriverId") String fleetDriverId,
            @Param("businessUserId") String businessUserId,
            @Param("orderCode") String orderCode,
            @Param("kind") String kind,
            @Param("amount") BigDecimal amount);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select s from CodSettlement s where s.orderId = :orderId and s.driverUserId = :driverUserId")
    Optional<CodSettlement> findForUpdate(
            @Param("orderId") String orderId,
            @Param("driverUserId") String driverUserId);

    Optional<CodSettlement> findByOrderIdAndDriverUserId(String orderId, String driverUserId);
}
