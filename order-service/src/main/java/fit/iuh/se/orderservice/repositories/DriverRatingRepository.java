package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.DriverRating;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface DriverRatingRepository extends JpaRepository<DriverRating, UUID> {
    Optional<DriverRating> findByOrderIdAndDriverId(UUID orderId, UUID driverId);

    List<DriverRating> findByOrderIdIn(Collection<UUID> orderIds);

    List<DriverRating> findByDriverIdAndOrderIdIn(UUID driverId, Collection<UUID> orderIds);

    /** Các đánh giá gần nhất của một tài xế — cửa sổ tính điểm trung bình. */
    List<DriverRating> findByDriverIdOrderByCreatedAtDesc(UUID driverId, Pageable pageable);

    /**
     * {@code limit} đánh giá gần nhất của MỖI tài xế trong {@code driverIds}, một câu duy nhất
     * (cùng thứ tự "mới nhất trước" với {@link #findByDriverIdOrderByCreatedAtDesc}).
     * Mỗi dòng: [driver_id (UUID), stars (Number)].
     */
    @Query(value = """
            select t.driver_id, t.stars
            from (
                select r.driver_id, r.stars,
                       row_number() over (partition by r.driver_id order by r.created_at desc) as rn
                from driver_ratings r
                where r.driver_id in (:driverIds)
            ) t
            where t.rn <= :limit
            """, nativeQuery = true)
    List<Object[]> findLatestStarsPerDriver(@Param("driverIds") Collection<UUID> driverIds, @Param("limit") int limit);

    @Query("select distinct r.driverId from DriverRating r")
    List<UUID> findDistinctDriverIds();
}
