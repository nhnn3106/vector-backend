package fit.iuh.se.paymentservice.repository;

import fit.iuh.se.paymentservice.entity.PlatformRevenueEntry;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;

@Repository
public interface PlatformRevenueEntryRepository extends JpaRepository<PlatformRevenueEntry, Long> {

    boolean existsBySourceKey(String sourceKey);

    /** [from, to) theo thời điểm phát sinh, cũ trước. */
    List<PlatformRevenueEntry> findByOccurredAtGreaterThanEqualAndOccurredAtLessThanOrderByOccurredAtAsc(
            Instant from, Instant to);
}
