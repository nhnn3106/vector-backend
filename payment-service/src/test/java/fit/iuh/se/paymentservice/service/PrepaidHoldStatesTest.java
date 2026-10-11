package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class PrepaidHoldStatesTest {

    private static PaymentTransaction tx(TransactionType type, TransactionStatus status, String orderId, String amount) {
        return PaymentTransaction.builder().transactionType(type).status(status)
                .orderId(orderId).amount(new BigDecimal(amount)).build();
    }

    @Test
    void holdsAreMarkedByWhatHappenedToTheirOrder() {
        PaymentTransaction settled = tx(TransactionType.PAYMENT, TransactionStatus.PENDING, "a", "20000");
        PaymentTransaction refunded = tx(TransactionType.PAYMENT, TransactionStatus.PENDING, "b", "20000");
        PaymentTransaction open = tx(TransactionType.PAYMENT, TransactionStatus.PENDING, "c", "20000");
        PaymentTransaction failedDelivery = tx(TransactionType.PAYMENT, TransactionStatus.PENDING, "d", "20000");
        PaymentTransaction partlyRefunded = tx(TransactionType.PAYMENT, TransactionStatus.PENDING, "e", "20000");
        PaymentTransaction settleRow = tx(TransactionType.PAYMENT, TransactionStatus.SUCCESS, "a", "20000");

        PrepaidHoldStates.annotate(List.of(
                settled, refunded, open, failedDelivery, partlyRefunded, settleRow,
                tx(TransactionType.REFUND, TransactionStatus.SUCCESS, "b", "20000"),
                tx(TransactionType.PAYMENT, TransactionStatus.SUCCESS, "d", "20000"),
                tx(TransactionType.RETURN_FEE_CHARGE, TransactionStatus.SUCCESS, "d", "10000"),
                tx(TransactionType.REFUND, TransactionStatus.SUCCESS, "e", "5000"),
                tx(TransactionType.DEPOSIT, TransactionStatus.SUCCESS, null, "500000")));

        assertEquals(PrepaidHoldStates.SETTLED, settled.getHoldState());
        assertEquals(PrepaidHoldStates.REFUNDED, refunded.getHoldState());
        assertEquals(PrepaidHoldStates.HELD, open.getHoldState());
        assertEquals(PrepaidHoldStates.SETTLED, failedDelivery.getHoldState());
        assertEquals(PrepaidHoldStates.HELD, partlyRefunded.getHoldState());
        assertNull(settleRow.getHoldState(), "chỉ dòng giữ tiền mới có holdState");
    }

    @Test
    void aHoldWithoutOrderIdStaysHeld() {
        PaymentTransaction legacy = tx(TransactionType.PAYMENT, TransactionStatus.PENDING, null, "20000");
        PrepaidHoldStates.annotate(List.of(legacy));
        assertEquals(PrepaidHoldStates.HELD, legacy.getHoldState());
    }
}
