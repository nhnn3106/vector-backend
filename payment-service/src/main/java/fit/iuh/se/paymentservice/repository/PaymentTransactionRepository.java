package fit.iuh.se.paymentservice.repository;

import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.entity.Wallet;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import jakarta.persistence.LockModeType;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

@Repository
public interface PaymentTransactionRepository extends JpaRepository<PaymentTransaction, Long> {
    List<PaymentTransaction> findByWalletAndReferenceTypeAndStatus(
            Wallet wallet, String referenceType, fit.iuh.se.paymentservice.entity.TransactionStatus status);
    List<PaymentTransaction> findByWalletId(Long walletId);
    List<PaymentTransaction> findByWalletIdOrderByCreatedAtDesc(Long walletId);
    Optional<PaymentTransaction> findByReferenceCode(String referenceCode);
    List<PaymentTransaction> findByStatusOrderByCreatedAtAsc(fit.iuh.se.paymentservice.entity.TransactionStatus status);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select transaction from PaymentTransaction transaction where transaction.id = :id")
    Optional<PaymentTransaction> findByIdForUpdate(@Param("id") Long id);
    List<PaymentTransaction> findByOrderId(String orderId);

    /** Ghi bù sổ doanh thu nền tảng từ các bút toán chia cước đã có. */
    List<PaymentTransaction> findByTransactionTypeIn(Collection<TransactionType> transactionTypes);

    boolean existsByOrderIdAndTransactionTypeIn(String orderId, Collection<TransactionType> transactionTypes);
    /**
     * Loại trùng theo (orderId, ví) thay vì chỉ orderId — một đơn có thể bị
     * chia cho nhiều tài xế khác nhau, mỗi người có một ví riêng nên đều phải
     * được cấn trừ cước cho phần của mình; loại trùng theo orderId thôi sẽ
     * chặn nhầm tài xế thứ hai chỉ vì tài xế thứ nhất đã được trả trước đó.
     */
    boolean existsByOrderIdAndWalletAndTransactionTypeIn(String orderId, Wallet wallet, Collection<TransactionType> transactionTypes);
    boolean existsByOrderIdAndWalletAndTransactionTypeAndStatus(
            String orderId, Wallet wallet, TransactionType transactionType,
            fit.iuh.se.paymentservice.entity.TransactionStatus status);
    Optional<PaymentTransaction> findFirstByOrderIdAndTransactionTypeAndStatus(
            String orderId, TransactionType transactionType, fit.iuh.se.paymentservice.entity.TransactionStatus status);
    Optional<PaymentTransaction> findFirstByOrderIdAndTransactionType(String orderId, TransactionType transactionType);
    Optional<PaymentTransaction> findFirstByOrderIdAndReferenceIdAndTransactionTypeAndStatus(
            String orderId, String referenceId, TransactionType transactionType,
            fit.iuh.se.paymentservice.entity.TransactionStatus status);
    Optional<PaymentTransaction> findFirstByOrderIdAndReferenceIdAndTransactionType(
            String orderId, String referenceId, TransactionType transactionType);
    boolean existsByOrderIdAndReferenceIdAndTransactionTypeAndStatus(
            String orderId, String referenceId, TransactionType transactionType,
            fit.iuh.se.paymentservice.entity.TransactionStatus status);

    /** Tổng tiền giữ phí ship (PAYMENT PENDING) của một đơn trong một ví. */
    @Query(value = """
            SELECT COALESCE(SUM(amount), 0) FROM payment_transactions
            WHERE wallet_id = :walletId AND order_id = :orderId
              AND transaction_type = 'PAYMENT' AND status = 'PENDING'
            """, nativeQuery = true)
    java.math.BigDecimal sumPrepaidHeld(@Param("walletId") Long walletId, @Param("orderId") String orderId);

    /** Tổng đã tất toán (PAYMENT SUCCESS) + đã hoàn (REFUND SUCCESS) phí ship của một đơn trong một ví. */
    @Query(value = """
            SELECT COALESCE(SUM(amount), 0) FROM payment_transactions
            WHERE wallet_id = :walletId AND order_id = :orderId
              AND transaction_type IN ('PAYMENT', 'REFUND') AND status = 'SUCCESS'
            """, nativeQuery = true)
    java.math.BigDecimal sumPrepaidReleased(@Param("walletId") Long walletId, @Param("orderId") String orderId);
}
