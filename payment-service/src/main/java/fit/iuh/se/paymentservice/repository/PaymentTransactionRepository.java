package fit.iuh.se.paymentservice.repository;

import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.entity.Wallet;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

@Repository
public interface PaymentTransactionRepository extends JpaRepository<PaymentTransaction, Long> {
    List<PaymentTransaction> findByWalletId(Long walletId);
    List<PaymentTransaction> findByWalletIdOrderByCreatedAtDesc(Long walletId);
    Optional<PaymentTransaction> findByReferenceCode(String referenceCode);
    List<PaymentTransaction> findByOrderId(String orderId);

    /**
     * Bút toán thu hộ và quyết toán của một nhóm ví, cũ nhất trước.
     *
     * <p>Dùng để tính khoản thu hộ cũ nhất còn treo: một truy vấn cho cả danh
     * sách rồi gom trong bộ nhớ, thay vì hỏi từng ví một.
     */
    @Query("select t from PaymentTransaction t where t.wallet.id in :walletIds "
            + "and t.transactionType in :types order by t.createdAt asc")
    List<PaymentTransaction> findByWalletIdsAndTypes(
            @Param("walletIds") List<Long> walletIds,
            @Param("types") List<TransactionType> types);
    boolean existsByOrderIdAndTransactionTypeIn(String orderId, Collection<TransactionType> transactionTypes);
    /**
     * Loại trùng theo (orderId, ví) thay vì chỉ orderId — một đơn có thể bị
     * chia cho nhiều tài xế khác nhau, mỗi người có một ví riêng nên đều phải
     * được cấn trừ cước cho phần của mình; loại trùng theo orderId thôi sẽ
     * chặn nhầm tài xế thứ hai chỉ vì tài xế thứ nhất đã được trả trước đó.
     */
    boolean existsByOrderIdAndWalletAndTransactionTypeIn(String orderId, Wallet wallet, Collection<TransactionType> transactionTypes);
    Optional<PaymentTransaction> findFirstByOrderIdAndTransactionTypeAndStatus(
            String orderId, TransactionType transactionType, fit.iuh.se.paymentservice.entity.TransactionStatus status);
}
