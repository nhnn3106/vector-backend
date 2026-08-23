package iuh.fit.se.fleetservice.repository;

import iuh.fit.se.fleetservice.entity.VehicleCategories;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.Optional;
import java.util.UUID;

@Repository
public interface VehicleCategoryRepository extends JpaRepository<VehicleCategories, UUID> {
    boolean existsByName(String name);

    Optional<VehicleCategories> findByName(String name);
}
