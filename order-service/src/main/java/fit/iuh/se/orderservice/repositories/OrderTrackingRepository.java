package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.Order;
import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.Repository;
import org.springframework.data.repository.query.Param;

import java.util.Optional;
import java.util.UUID;

/**
 * Truy vấn riêng của link theo dõi công khai — tách khỏi OrderRepository để
 * phần công khai chỉ có đúng những thao tác nó cần.
 */
public interface OrderTrackingRepository extends Repository<Order, UUID> {

    @EntityGraph(attributePaths = {"contact", "items"})
    Optional<Order> findByTrackingToken(String trackingToken);

    @EntityGraph(attributePaths = {"contact", "items"})
    Optional<Order> findById(UUID id);

    /**
     * Gán token cho đơn cũ chưa có (dòng chèn tay sau V6). Native + điều kiện
     * IS NULL: hai request song song không ghi đè token của nhau, và không đụng
     * updated_at — báo cáo hạng thành viên dùng updated_at làm mốc giao cho đơn
     * cũ thiếu delivered_at.
     */
    @Modifying(clearAutomatically = true)
    @Query(value = "UPDATE orders SET tracking_token = :token WHERE id = :id AND tracking_token IS NULL",
            nativeQuery = true)
    int assignTokenIfMissing(@Param("id") UUID id, @Param("token") String token);

    @Query("select o.trackingToken from Order o where o.id = :id")
    Optional<String> findTrackingTokenById(@Param("id") UUID id);
}
