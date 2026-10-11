package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.math.BigDecimal;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class PaymentReviewServiceTest {
    @Mock private PaymentTransactionRepository transactionRepository;
    @InjectMocks private PaymentReviewService service;

    private PaymentTransaction review(TransactionStatus status) {
        PaymentTransaction tx = PaymentTransaction.builder().id(7L).amount(new BigDecimal("450000"))
                .transactionType(TransactionType.UNMATCHED_SEPAY_TRANSFER).status(status)
                .description("Chuyển khoản không khớp mã").build();
        when(transactionRepository.findByIdForUpdate(7L)).thenReturn(Optional.of(tx));
        return tx;
    }

    @Test
    void dismissClosesAnOpenReviewWithAnAuditNote() {
        PaymentTransaction tx = review(TransactionStatus.NEEDS_REVIEW);
        when(transactionRepository.save(any())).thenAnswer(call -> call.getArgument(0));

        PaymentTransaction closed = service.dismiss(7L, "Đã đối soát", "admin-1");

        assertSame(tx, closed);
        assertEquals(TransactionStatus.FAILED, closed.getStatus());
        assertTrue(closed.getDescription().endsWith("Reviewed by admin-1: Đã đối soát"));
    }

    @Test
    void dismissingAnAlreadyClosedReviewIsAConflict() {
        PaymentTransaction tx = review(TransactionStatus.FAILED);
        String before = tx.getDescription();

        assertThrows(IllegalStateException.class, () -> service.dismiss(7L, "Lần hai", "admin-2"));

        assertEquals(before, tx.getDescription(), "lý do của lần đóng đầu không bị ghi đè");
        verify(transactionRepository, never()).save(any());
    }
}
