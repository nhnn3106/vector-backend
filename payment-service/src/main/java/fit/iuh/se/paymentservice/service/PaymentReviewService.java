package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;

@Service
@RequiredArgsConstructor
public class PaymentReviewService {

    private final PaymentTransactionRepository transactionRepository;

    @Transactional(readOnly = true)
    public List<PaymentTransaction> findPendingReviews() {
        return transactionRepository.findByStatusOrderByCreatedAtAsc(TransactionStatus.NEEDS_REVIEW);
    }

    @Transactional
    public PaymentTransaction dismiss(Long transactionId, String reason, String reviewerUserId) {
        PaymentTransaction transaction = transactionRepository.findByIdForUpdate(transactionId)
                .orElseThrow(() -> new IllegalArgumentException("Review transaction was not found."));
        if (transaction.getTransactionType() != TransactionType.UNMATCHED_SEPAY_TRANSFER) {
            throw new IllegalStateException("Only unmatched Sepay transfers can be reviewed.");
        }
        if (transaction.getStatus() == TransactionStatus.FAILED) {
            // Đóng lần hai trước đây vẫn trả 200 như vừa xử lý xong: hai admin bấm
            // cùng lúc đều tưởng mình là người đóng, lý do của người sau bị mất.
            throw new IllegalStateException("Review transaction was already closed.");
        }
        if (transaction.getStatus() != TransactionStatus.NEEDS_REVIEW) {
            throw new IllegalStateException("Only NEEDS_REVIEW transactions can be dismissed.");
        }

        String original = transaction.getDescription() == null ? "" : transaction.getDescription().trim();
        String audit = "Reviewed by " + reviewerUserId + ": " + reason.trim();
        transaction.setDescription(original.isEmpty() ? audit : original + " | " + audit);
        transaction.setStatus(TransactionStatus.FAILED);
        return transactionRepository.save(transaction);
    }
}
