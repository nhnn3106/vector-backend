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

    /**
     * Ví còn giữ tiền thu hộ chưa nộp.
     *
     * <p>Lấy cả ví đã khoá COD mà dư nợ đã về 0: đó là trạng thái bất thường
     * (khoá không được gỡ) và kế toán cần thấy để xử lý, chứ không phải lọc bỏ.
     */
    @Query("select w from Wallet w where w.codHoldingBalance > 0 or w.isCodLocked = true "
            + "order by w.codHoldingBalance desc")
    List<Wallet> findCodOutstandingWallets();

    /**
     * Các ví đã ký quỹ đủ (depositBalance > 0) trong danh sách đưa vào. Tài xế
     * chưa từng tạo ví (chưa từng đụng tới ví) sẽ không xuất hiện ở đây — đúng
     * ý nghĩa "chưa ký quỹ", khác với quy ước isCodLocked (ví chưa tạo coi như
     * không nợ COD).
     */
    @Query("select w.userId from Wallet w where w.userId in :userIds and w.depositBalance > 0")
    List<String> findDepositSufficientUserIds(@Param("userIds") List<String> userIds);
}
