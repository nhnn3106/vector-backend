package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.OrderHistory;
import org.springframework.data.mongodb.repository.MongoRepository;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;
import java.util.Optional;

@Repository
public interface OrderHistoryRepository extends MongoRepository<OrderHistory, UUID> {
    List<OrderHistory> findByOrderIdOrderByCreatedAtDesc(UUID orderId);

    List<OrderHistory> findByOrderIdInOrderByCreatedAtDesc(Collection<UUID> orderIds);

    Optional<OrderHistory> findFirstByEvidenceImageUrl(String evidenceImageUrl);
}
