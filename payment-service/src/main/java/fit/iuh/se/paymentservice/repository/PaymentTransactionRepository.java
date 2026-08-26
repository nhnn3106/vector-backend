package fit.iuh.se.paymentservice.repository;

import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

@Repository
public interface PaymentTransactionRepository extends JpaRepository<PaymentTransaction, Long> {
    List<PaymentTransaction> findByWalletId(Long walletId);
    List<PaymentTransaction> findByWalletIdOrderByCreatedAtDesc(Long walletId);
    Optional<PaymentTransaction> findByReferenceCode(String referenceCode);
    List<PaymentTransaction> findByOrderId(String orderId);
}
