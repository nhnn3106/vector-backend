package iuh.fit.se.fleetservice.repository;

import iuh.fit.se.fleetservice.entity.Drivers;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;
import java.util.UUID;

public interface DriversRepository extends JpaRepository<Drivers, UUID> {
    Optional<Drivers> findByUserId(UUID userId);
}