package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.claim.ClaimStatus;
import fit.iuh.se.orderservice.entities.claim.ParcelClaim;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

public interface ParcelClaimRepository extends JpaRepository<ParcelClaim, UUID> {
    List<ParcelClaim> findByOrderIdOrderByCreatedAtDesc(UUID orderId);

    List<ParcelClaim> findByBusinessUserIdOrderByCreatedAtDesc(UUID businessUserId);

    List<ParcelClaim> findByStatusInOrderByCreatedAtDesc(Collection<ClaimStatus> statuses);

    List<ParcelClaim> findAllByOrderByCreatedAtDesc();

    @Query("select count(c) from ParcelClaim c where c.businessUserId = ?1 and c.status = fit.iuh.se.orderservice.entities.claim.ClaimStatus.REJECTED")
    long countRejectedByBusiness(UUID businessUserId);

    @Query("select count(c) from ParcelClaim c where c.businessUserId = ?1")
    long countByBusiness(UUID businessUserId);

    @Query("select count(distinct c) from ParcelClaim c join c.units u where u.driverId = ?1 and c.liability = 'DRIVER' and c.decidedAt >= ?2")
    long countDriverFaultsSince(UUID driverId, java.time.LocalDateTime since);

    List<ParcelClaim> findByStatusAndDueAtBefore(ClaimStatus status, java.time.LocalDateTime now);

    List<ParcelClaim> findBySanctionStatus(String sanctionStatus);

    @Query("select distinct c from ParcelClaim c join c.units u where u.driverId = ?1 order by c.createdAt desc")
    List<ParcelClaim> findForDriver(UUID driverId);

    /** Ứng viên chứa URL ảnh (cột JSON text); người gọi phải kiểm lại đúng phần tử. */
    List<ParcelClaim> findByEvidenceUrlsContaining(String fileUrl);
}
