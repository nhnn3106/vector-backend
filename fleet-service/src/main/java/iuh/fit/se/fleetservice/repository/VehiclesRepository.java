package iuh.fit.se.fleetservice.repository;

import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;

import iuh.fit.se.fleetservice.entity.Vehicles;

public interface VehiclesRepository extends JpaRepository<Vehicles, UUID> {
    Optional<Vehicles> findByPlateNumber(String plateNumber);
}