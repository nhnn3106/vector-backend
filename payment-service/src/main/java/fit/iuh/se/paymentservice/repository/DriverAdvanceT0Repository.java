package fit.iuh.se.paymentservice.repository;

import fit.iuh.se.paymentservice.entity.DriverAdvanceT0;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

@Repository
public interface DriverAdvanceT0Repository extends JpaRepository<DriverAdvanceT0, Long> {
    List<DriverAdvanceT0> findByDriverIdOrderByDisbursedAtDesc(String driverId);
    Optional<DriverAdvanceT0> findByManifestId(String manifestId);
    Optional<DriverAdvanceT0> findByAdvanceCode(String advanceCode);
}
