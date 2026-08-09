package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.OrderHistory;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.UUID;

@Repository
public interface OrderHistoryRepository extends JpaRepository<OrderHistory, UUID> {
    List<OrderHistory> findByOrderIdOrderByCreatedAtDesc(UUID orderId);
}
