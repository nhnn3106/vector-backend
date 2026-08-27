package fit.iuh.se.paymentservice.repository;

import fit.iuh.se.paymentservice.entity.WithdrawalRequest;
import fit.iuh.se.paymentservice.entity.WithdrawalStatus;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.math.BigDecimal;
import java.util.List;
import java.util.Optional;

@Repository
public interface WithdrawalRequestRepository extends JpaRepository<WithdrawalRequest, Long> {
    List<WithdrawalRequest> findByUserIdOrderByRequestedAtDesc(String userId);

    List<WithdrawalRequest> findByStatusOrderByRequestedAtAsc(WithdrawalStatus status);

    Optional<WithdrawalRequest> findByRequestCode(String requestCode);

    boolean existsByUserIdAndStatus(String userId, WithdrawalStatus status);

    /** Tổng tiền đang chờ duyệt, dùng cho bảng đối soát của quản trị viên. */
    @org.springframework.data.jpa.repository.Query(
            "select coalesce(sum(w.amount), 0) from WithdrawalRequest w where w.status = :status")
    BigDecimal sumAmountByStatus(@org.springframework.data.repository.query.Param("status") WithdrawalStatus status);
}
