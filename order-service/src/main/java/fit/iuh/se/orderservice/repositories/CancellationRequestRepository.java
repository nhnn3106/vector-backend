package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.CancellationRequest;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import jakarta.persistence.LockModeType;

import java.util.Optional;
import java.util.UUID;

public interface CancellationRequestRepository extends JpaRepository<CancellationRequest, UUID> {
    Optional<CancellationRequest> findByOperationKey(UUID operationKey);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    Optional<CancellationRequest> findLockedByOperationKey(UUID operationKey);
}
