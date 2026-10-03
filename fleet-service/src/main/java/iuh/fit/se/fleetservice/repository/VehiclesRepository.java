package iuh.fit.se.fleetservice.repository;

import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;

import iuh.fit.se.fleetservice.entity.Vehicles;
import iuh.fit.se.fleetservice.enums.VehicleType;
import java.util.List;

public interface VehiclesRepository extends JpaRepository<Vehicles, UUID> {
    Optional<Vehicles> findByPlateNumber(String plateNumber);
    List<Vehicles> findByVehicleCategories_VehicleType(VehicleType vehicleType);
    long countByVehicleCategories_Id(UUID categoryId);
    long countByStatus(iuh.fit.se.fleetservice.enums.VehicleStatus status);
}