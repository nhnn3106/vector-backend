package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.DriverDeliveryOutcome;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

public interface DriverDeliveryOutcomeRepository extends JpaRepository<DriverDeliveryOutcome, UUID> {
    boolean existsByTaskId(UUID taskId);

    List<DriverDeliveryOutcome> findByDriverIdAndCompletedAtAfter(UUID driverId, LocalDateTime since);

    List<DriverDeliveryOutcome> findByDriverIdInAndCompletedAtAfter(java.util.Collection<UUID> driverIds, LocalDateTime since);

    @Query("select distinct o.driverId from DriverDeliveryOutcome o")
    List<UUID> findDistinctDriverIds();
}
