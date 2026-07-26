package iuh.fit.se.fleetservice.repository;

import iuh.fit.se.fleetservice.entity.Vehicles;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;
import java.util.UUID;

public interface VehiclesRepository extends JpaRepository<Vehicles, UUID> {
    Optional<Vehicles> findByPlateNumber(String plateNumber);
}