package fit.iuh.se.paymentservice.repository;

import fit.iuh.se.paymentservice.entity.Wallet;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

@Repository
public interface WalletRepository extends JpaRepository<Wallet, Long> {
    Optional<Wallet> findByUserId(String userId);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT w FROM Wallet w WHERE w.userId = :userId")
    Optional<Wallet> findByUserIdWithLock(@Param("userId") String userId);

    /** Các ví đang bị khoá COD trong danh sách đưa vào. */
    @Query("select w.userId from Wallet w where w.userId in :userIds and w.isCodLocked = true")
    List<String> findCodLockedUserIds(@Param("userIds") List<String> userIds);
}
