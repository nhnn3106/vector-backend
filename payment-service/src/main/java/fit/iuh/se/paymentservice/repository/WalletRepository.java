package fit.iuh.se.paymentservice.repository;

import fit.iuh.se.paymentservice.entity.Wallet;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

@Repository
public interface WalletRepository extends JpaRepository<Wallet, Long> {
    Optional<Wallet> findByUserId(String userId);

    /** Nhiều ví một lượt theo id người dùng (thay cho {@link #findByUserId} gọi từng id). */
    List<Wallet> findByUserIdIn(java.util.Collection<String> userIds);

    /** Ví đang âm (tài xế/doanh nghiệp nợ nền tảng) — cho khối đối chiếu của báo cáo doanh thu. */
    List<Wallet> findByBalanceLessThan(java.math.BigDecimal amount);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT w FROM Wallet w WHERE w.userId = :userId")
    Optional<Wallet> findByUserIdWithLock(@Param("userId") String userId);

    @Modifying
    @Query(value = """
            INSERT INTO wallets
                (user_id, balance, hold_balance, margin_loan_balance,
                 credit_limit, auto_deduct_rate, currency, created_at, updated_at)
            VALUES (:userId, 0, 0, 0, 0, 0.5, 'VND', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            ON CONFLICT (user_id) DO NOTHING
            """, nativeQuery = true)
    int insertIfAbsent(@Param("userId") String userId);
}
