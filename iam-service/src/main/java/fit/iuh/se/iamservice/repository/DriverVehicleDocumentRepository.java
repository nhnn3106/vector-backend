package fit.iuh.se.iamservice.repository;

import fit.iuh.se.iamservice.model.DriverVehicleDocument;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.Optional;
import java.util.UUID;

@Repository
public interface DriverVehicleDocumentRepository extends JpaRepository<DriverVehicleDocument, UUID> {
    Optional<DriverVehicleDocument> findByDriverId(UUID driverId);
}
