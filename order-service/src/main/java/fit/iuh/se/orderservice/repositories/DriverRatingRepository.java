package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.DriverRating;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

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

    @Query("select distinct r.driverId from DriverRating r")
    List<UUID> findDistinctDriverIds();
}
