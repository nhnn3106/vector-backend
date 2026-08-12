package fit.iuh.se.iamservice.repository;

import fit.iuh.se.iamservice.model.Enterprise;
import fit.iuh.se.iamservice.model.VerifyStatus;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.Optional;
import java.util.UUID;

@Repository
public interface EnterpriseRepository extends JpaRepository<Enterprise, UUID> {
    Optional<Enterprise> findByUserId(UUID userId);
    Optional<Enterprise> findByTaxCode(String taxCode);
    Page<Enterprise> findByVerifyStatus(VerifyStatus verifyStatus, Pageable pageable);
}
