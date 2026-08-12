package iuh.fit.se.fleetservice.repository;

import iuh.fit.se.fleetservice.entity.VehicleBookings;
import iuh.fit.se.fleetservice.enums.VehicleBookingStatus;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface VehicleBookingsRepository extends JpaRepository<VehicleBookings, UUID> {
    Optional<VehicleBookings> findByBookingCode(String bookingCode);

    List<VehicleBookings> findByVehicle_Id(UUID vehicleId);

    List<VehicleBookings> findByDriver_Id(UUID driverId);

    List<VehicleBookings> findByStatus(VehicleBookingStatus status);
}