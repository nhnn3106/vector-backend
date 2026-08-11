package iuh.fit.se.fleetservice.repository;

import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;

import iuh.fit.se.fleetservice.entity.Drivers;

public interface DriversRepository extends JpaRepository<Drivers, UUID> {
    Optional<Drivers> findByUserId(UUID userId);
    Optional<Drivers> findByCurrentVehicleId(UUID currentVehicleId);
    long countByStatus(iuh.fit.se.fleetservice.enums.DriverStatus status);
}