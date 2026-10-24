package fit.iuh.se.iamservice.repository;

import fit.iuh.se.iamservice.model.Driver;
import fit.iuh.se.iamservice.model.VerifyStatus;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface DriverRepository extends JpaRepository<Driver, UUID> {
    Optional<Driver> findByUserId(UUID userId);
    Optional<Driver> findByNationalId(String nationalId);
    Optional<Driver> findByLicenseNumber(String licenseNumber);
    Page<Driver> findByVerifyStatus(VerifyStatus verifyStatus, Pageable pageable);

    @Query("select d.id from Driver d where d.verifyStatus = :verifyStatus")
    List<UUID> findIdsByVerifyStatus(@Param("verifyStatus") VerifyStatus verifyStatus);
}
