package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.service.WalletStatementCalculator.Balances;
import fit.iuh.se.paymentservice.service.WalletStatementCalculator.Category;
import fit.iuh.se.paymentservice.service.WalletStatementCalculator.CategoryTotal;
import fit.iuh.se.paymentservice.service.WalletStatementCalculator.Entry;
import fit.iuh.se.paymentservice.service.WalletStatementCalculator.Result;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Toán của bảng kê đối soát ví: quy bút toán → biến động, đầu kỳ + phát sinh = cuối kỳ, phát hiện lệch. */
class WalletStatementCalculatorTest {

    private static final LocalDateTime OCT_1 = LocalDateTime.of(2026, 9, 30, 17, 0);  // 00:00 01/10 giờ VN, theo UTC
    private static final LocalDateTime NOV_1 = LocalDateTime.of(2026, 10, 31, 17, 0); // 00:00 01/11 giờ VN, theo UTC

    private long nextId = 1;

    private Entry tx(TransactionType type, TransactionStatus status, String amount, LocalDateTime createdAt,
                     LocalDateTime updatedAt, String balanceBefore, String orderId) {
        return new Entry(nextId++, type, status, new BigDecimal(amount), createdAt,
                updatedAt != null ? updatedAt : createdAt,
                balanceBefore != null ? new BigDecimal(balanceBefore) : null, orderId, null, null);
    }

    private static LocalDateTime at(int month, int day, int hour) {
        return LocalDateTime.of(2026, month, day, hour, 0);
    }

    private static void assertMoney(String expected, BigDecimal actual) {
        assertEquals(0, new BigDecimal(expected).compareTo(actual), () -> "expected " + expected + " but was " + actual);
    }

    private static CategoryTotal category(Result result, Category category) {
        return result.categories().stream().filter(total -> total.category() == category).findFirst().orElseThrow();
    }

    /**
     * Một tháng điển hình: tháng 9 nạp tiền và có một đơn trả trước đã tất toán;
     * tháng 10 có đơn bị huỷ (giữ rồi hoàn), tiền COD về (dòng PENDING tạo từ
     * tháng 9, sửa thành SUCCESS tháng 10), phí hoàn hàng, lệnh rút được duyệt.
     */
    private List<Entry> typicalLedger() {
        List<Entry> ledger = new ArrayList<>();
        ledger.add(tx(TransactionType.DEPOSIT, TransactionStatus.SUCCESS, "1000000", at(9, 5, 3), null, null, null));
        ledger.add(tx(TransactionType.PAYMENT, TransactionStatus.PENDING, "30000", at(9, 10, 3), null, "1000000", "order-a"));
        ledger.add(tx(TransactionType.PAYMENT, TransactionStatus.SUCCESS, "30000", at(9, 12, 3), null, null, "order-a"));
        // Phiên QR tạo 28/09 (PENDING), khách chuyển khoản 04/10.
        ledger.add(tx(TransactionType.COD_REMITTANCE_TO_BUSINESS, TransactionStatus.SUCCESS, "500000",
                at(9, 28, 3), at(10, 4, 3), "970000", "order-c"));
        ledger.add(tx(TransactionType.PAYMENT, TransactionStatus.PENDING, "20000", at(10, 2, 3), null, "970000", "order-b"));
        ledger.add(tx(TransactionType.REFUND, TransactionStatus.SUCCESS, "20000", at(10, 3, 3), null, null, "order-b"));
        ledger.add(tx(TransactionType.RETURN_FEE_CHARGE, TransactionStatus.SUCCESS, "13000", at(10, 5, 3), null, "1470000", "order-d"));
        ledger.add(tx(TransactionType.SHIPPING_FEE_CHARGE, TransactionStatus.SUCCESS, "26000", at(10, 5, 4), null, "1457000", "order-d"));
        ledger.add(tx(TransactionType.WITHDRAWAL, TransactionStatus.SUCCESS, "100000", at(10, 6, 3), at(10, 7, 3), "1431000", null));
        // Dòng COD chờ khách chuyển khoản không làm đổi số dư.
        ledger.add(tx(TransactionType.COD_REMITTANCE_TO_BUSINESS, TransactionStatus.PENDING, "70000", at(10, 8, 3), null, null, "order-e"));
        return ledger;
    }

    @Test
    void typicalMonthReconcilesAgainstTheRealWallet() {
        // 1.000.000 − 30.000 + 500.000 − 13.000 − 26.000 − 100.000 = 1.331.000; không còn gì đang giữ.
        Balances wallet = new Balances(new BigDecimal("1331000"), BigDecimal.ZERO);

        Result result = WalletStatementCalculator.compute(typicalLedger(), wallet, OCT_1, NOV_1,
                List.of("order-b", "order-c", "order-d"));

        assertMoney("970000", result.opening().available());
        assertMoney("0", result.opening().held());
        assertMoney("1331000", result.ledgerClosing().available());
        assertMoney("0", result.ledgerClosing().held());
        assertMoney("1331000", result.walletClosing().available());
        assertTrue(result.difference().isZero());
        assertTrue(result.balanced());

        assertEquals(1, category(result, Category.PREPAID_HOLD).count());
        assertMoney("-20000", category(result, Category.PREPAID_HOLD).availableDelta());
        assertMoney("20000", category(result, Category.PREPAID_HOLD).heldDelta());
        assertMoney("0", category(result, Category.FEE_REFUND).totalDelta());
        assertMoney("500000", category(result, Category.COD_CREDIT).totalDelta());
        assertMoney("-13000", category(result, Category.RETURN_FEE).totalDelta());
        assertMoney("-26000", category(result, Category.FAILED_DELIVERY_FEE).totalDelta());
        assertMoney("0", category(result, Category.WITHDRAWAL_REQUEST).totalDelta());
        assertMoney("-100000", category(result, Category.WITHDRAWAL_PAID).totalDelta());
        assertEquals(0, category(result, Category.TOP_UP).count());
        assertEquals(0, category(result, Category.FEE_SETTLED).count());

        // Đầu kỳ + tổng phát sinh theo nhóm = cuối kỳ.
        BigDecimal movements = result.categories().stream().map(CategoryTotal::totalDelta)
                .reduce(BigDecimal.ZERO, BigDecimal::add);
        assertMoney(result.ledgerClosing().total().toPlainString(), result.opening().total().add(movements));

        assertMoney("20000", result.orderLedger().get("order-b").held());
        assertMoney("20000", result.orderLedger().get("order-b").refunded());
        assertMoney("500000", result.orderLedger().get("order-c").codCredited());
        assertMoney("13000", result.orderLedger().get("order-d").returnFee());
        assertMoney("26000", result.orderLedger().get("order-d").failedDeliveryFee());
    }

    @Test
    void codCreditCountsWhenTheMoneyArrivedNotWhenTheQrSessionWasCreated() {
        Balances wallet = new Balances(new BigDecimal("1331000"), BigDecimal.ZERO);
        Result september = WalletStatementCalculator.compute(typicalLedger(), wallet,
                LocalDateTime.of(2026, 8, 31, 17, 0), OCT_1, null);

        assertEquals(0, category(september, Category.COD_CREDIT).count());
        assertMoney("970000", september.ledgerClosing().available());
        assertMoney("970000", september.walletClosing().available());
        assertTrue(september.balanced());
    }

    @Test
    void withdrawalRequestedInPeriodButRejectedLaterStaysHeldAtPeriodEnd() {
        List<Entry> ledger = new ArrayList<>();
        ledger.add(tx(TransactionType.DEPOSIT, TransactionStatus.SUCCESS, "300000", at(9, 20, 3), null, null, null));
        ledger.add(tx(TransactionType.WITHDRAWAL, TransactionStatus.CANCELLED, "200000", at(10, 30, 3), at(11, 2, 3), "300000", null));
        Balances wallet = new Balances(new BigDecimal("300000"), BigDecimal.ZERO);

        Result october = WalletStatementCalculator.compute(ledger, wallet, OCT_1, NOV_1, null);

        assertMoney("100000", october.ledgerClosing().available());
        assertMoney("200000", october.ledgerClosing().held());
        assertMoney("100000", october.walletClosing().available());
        assertMoney("200000", october.walletClosing().held());
        assertTrue(october.balanced());
        assertEquals(0, category(october, Category.WITHDRAWAL_RETURNED).count());

        Result november = WalletStatementCalculator.compute(ledger, wallet, NOV_1, NOV_1.plusDays(30), null);
        assertEquals(1, category(november, Category.WITHDRAWAL_RETURNED).count());
        assertMoney("300000", november.ledgerClosing().available());
        assertMoney("0", november.ledgerClosing().held());
        assertTrue(november.balanced());
    }

    @Test
    void balanceSetOutsideTheLedgerIsDetectedAtTheNextSnapshotAndOnlyFlagsThatPeriod() {
        // Ví demo được đặt thẳng 5.000.000 (không có bút toán), sau đó tạo đơn trả trước.
        List<Entry> ledger = new ArrayList<>();
        ledger.add(tx(TransactionType.PAYMENT, TransactionStatus.PENDING, "40000", at(9, 15, 3), null, "5000000", "order-x"));
        ledger.add(tx(TransactionType.PAYMENT, TransactionStatus.SUCCESS, "40000", at(9, 16, 3), null, null, "order-x"));
        ledger.add(tx(TransactionType.DEPOSIT, TransactionStatus.SUCCESS, "100000", at(10, 9, 3), null, null, null));
        Balances wallet = new Balances(new BigDecimal("5060000"), BigDecimal.ZERO);

        Result september = WalletStatementCalculator.compute(ledger, wallet, LocalDateTime.of(2026, 8, 31, 17, 0), OCT_1, null);
        assertFalse(september.balanced());
        assertMoney("5000000", september.unrecordedAdjustments());
        assertEquals(1, category(september, Category.UNRECORDED_ADJUSTMENT).count());
        assertTrue(september.difference().isZero());

        Result october = WalletStatementCalculator.compute(ledger, wallet, OCT_1, NOV_1, null);
        assertMoney("4960000", october.opening().available());
        assertMoney("5060000", october.walletClosing().available());
        assertTrue(october.balanced());
    }

    @Test
    void unexplainedDifferenceWithoutSnapshotIsReported() {
        List<Entry> ledger = new ArrayList<>();
        ledger.add(tx(TransactionType.DEPOSIT, TransactionStatus.SUCCESS, "200000", at(10, 3, 3), null, null, null));
        // Ví thật có 250.000: 50.000 không có bút toán nào giải thích.
        Balances wallet = new Balances(new BigDecimal("250000"), BigDecimal.ZERO);

        Result result = WalletStatementCalculator.compute(ledger, wallet, OCT_1, NOV_1, null);

        assertFalse(result.balanced());
        assertMoney("50000", result.difference().available());
        assertMoney("200000", result.ledgerClosing().available());
        assertMoney("250000", result.walletClosing().available());
    }

    @Test
    void movementsAfterThePeriodAreRemovedFromTheRealBalanceForTheClosingFigure() {
        List<Entry> ledger = new ArrayList<>();
        ledger.add(tx(TransactionType.DEPOSIT, TransactionStatus.SUCCESS, "500000", at(10, 3, 3), null, null, null));
        ledger.add(tx(TransactionType.PAYMENT, TransactionStatus.PENDING, "35000", at(11, 3, 3), null, "500000", "order-y"));
        Balances wallet = new Balances(new BigDecimal("465000"), new BigDecimal("35000"));

        Result october = WalletStatementCalculator.compute(ledger, wallet, OCT_1, NOV_1, null);

        assertMoney("500000", october.walletClosing().available());
        assertMoney("0", october.walletClosing().held());
        assertTrue(october.balanced());
        assertEquals(1, october.periodEvents().size());
    }

    @Test
    void periodBoundaryIsHalfOpen() {
        List<Entry> ledger = new ArrayList<>();
        ledger.add(tx(TransactionType.DEPOSIT, TransactionStatus.SUCCESS, "10000", OCT_1, null, null, null));
        ledger.add(tx(TransactionType.DEPOSIT, TransactionStatus.SUCCESS, "20000", NOV_1, null, null, null));
        Balances wallet = new Balances(new BigDecimal("30000"), BigDecimal.ZERO);

        Result result = WalletStatementCalculator.compute(ledger, wallet, OCT_1, NOV_1, null);

        assertEquals(1, category(result, Category.TOP_UP).count());
        assertMoney("10000", category(result, Category.TOP_UP).amount());
        assertMoney("0", result.opening().total());
        assertMoney("10000", result.walletClosing().total());
        assertTrue(result.balanced());
    }

    @Test
    void foreignTransactionTypesAreListedWithoutTouchingTheBalance() {
        List<Entry> ledger = new ArrayList<>();
        ledger.add(tx(TransactionType.NET_PAYOUT, TransactionStatus.SUCCESS, "12000", at(10, 3, 3), null, null, "order-z"));

        Result result = WalletStatementCalculator.compute(ledger, Balances.ZERO, OCT_1, NOV_1, List.of("order-z"));

        assertEquals(1, category(result, Category.OTHER).count());
        assertMoney("0", category(result, Category.OTHER).totalDelta());
        assertTrue(result.balanced());
        assertMoney("0", result.orderLedger().get("order-z").settled());
        assertNull(result.orderLedger().get("missing"));
    }

    @Test
    void walletChargedIntoNegativeStillReconciles() {
        // Phí hoàn được phép làm ví âm (WalletService#chargeBusiness).
        List<Entry> ledger = new ArrayList<>();
        ledger.add(tx(TransactionType.SHIPPING_FEE_CHARGE, TransactionStatus.SUCCESS, "26000", at(10, 10, 3), null, "0", "order-n"));
        ledger.add(tx(TransactionType.RETURN_FEE_CHARGE, TransactionStatus.SUCCESS, "13000", at(10, 10, 4), null, "-26000", "order-n"));
        Balances wallet = new Balances(new BigDecimal("-39000"), BigDecimal.ZERO);

        Result result = WalletStatementCalculator.compute(ledger, wallet, OCT_1, NOV_1, null);

        assertMoney("-39000", result.ledgerClosing().available());
        assertTrue(result.balanced());
    }
}
