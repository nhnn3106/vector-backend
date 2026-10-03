package fit.iuh.se.orderservice.repositories;

import fit.iuh.se.orderservice.entities.OrderCreateOperation;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;
import java.util.UUID;

public interface OrderCreateOperationRepository extends JpaRepository<OrderCreateOperation, UUID> {

    Optional<OrderCreateOperation> findByOrderId(UUID orderId);
}
