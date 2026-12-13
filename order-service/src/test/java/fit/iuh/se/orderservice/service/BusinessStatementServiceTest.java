package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.response.BusinessStatementResponse.CrossCheckLine;
import fit.iuh.se.orderservice.dto.response.BusinessStatementResponse.OrderLine;
import fit.iuh.se.orderservice.dto.response.BusinessStatementResponse.OrderTotals;
import fit.iuh.se.orderservice.dto.response.WalletStatementSection;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderContact;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.PricingQuote;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ReturnCause;
import fit.iuh.se.orderservice.enums.ServiceType;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.exception.BadRequestException;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Toán của bảng kê đối soát: kỳ, số bảng kê, tách cước từng đơn, đối chiếu sổ ví, tổng. */
class BusinessStatementServiceTest {

    private static final BigDecimal RETURN_FEE_RATE = new BigDecimal("0.5");

    private static BigDecimal money(long value) {
        return BigDecimal.valueOf(value);
    }

    private static void assertMoney(long expected, BigDecimal actual) {
        assertEquals(0, BigDecimal.valueOf(expected).compareTo(actual), () -> "expected " + expected + " but was " + actual);
    }

    private static Order order(OrderStatus status, String paymentMethod, long base, long tier, long voucher) {
        Order order = Order.builder()
                .id(UUID.randomUUID())
                .orderCode("ORD-" + status.name())
                .customerId(UUID.randomUUID())
                .status(status)
                .paymentMethod(paymentMethod)
                .serviceType(ServiceType.STANDARD)
                .baseShippingFee(money(base))
                .tierDiscountAmount(money(tier))
                .loyaltyVoucherAmount(money(voucher))
                .shippingFee(money(base - tier - voucher))
                .finalAmount(money(base - tier - voucher))
                .createdAt(LocalDateTime.of(2026, 10, 2, 1, 0))
                .updatedAt(LocalDateTime.of(2026, 10, 3, 9, 30))
                .build();
        order.setContact(OrderContact.builder().senderDistrict("Quận 1").receiverDistrict("Quận 7").build());
        return order;
    }

    private static ShipmentUnit unit(Order order, long declaredValue, ShipmentUnitStatus status, UUID driverId) {
        OrderItem item = OrderItem.builder().itemName("Hộp").quantity(1).declaredValue(money(declaredValue)).build();
        order.addItem(item);
        ShipmentUnit unit = ShipmentUnit.builder().orderItem(item).status(status).driverId(driverId).unitNumber(1).build();
        order.addShipmentUnit(unit);
        return unit;
    }

    private static WalletStatementSection.OrderLedger ledger(long held, long settled, long refunded,
                                                             long codCredited, long returnFee, long failedDeliveryFee) {
        return WalletStatementSection.OrderLedger.builder()
                .held(money(held)).settled(money(settled)).refunded(money(refunded))
                .codCredited(money(codCredited)).returnFee(money(returnFee)).failedDeliveryFee(money(failedDeliveryFee))
                .build();
    }

    // ── Kỳ & số bảng kê ──

    @Test
    void defaultPeriodIsTheCurrentCalendarMonthInVietnamTime() {
        BusinessStatementService.Period period = BusinessStatementService.resolvePeriod(null, null, LocalDate.of(2026, 10, 5));

        assertEquals(LocalDate.of(2026, 10, 1), period.fromDate());
        assertEquals(LocalDate.of(2026, 10, 31), period.toDate());
        assertEquals(Instant.parse("2026-09-30T17:00:00Z"), period.start());
        assertEquals(Instant.parse("2026-10-31T17:00:00Z"), period.end());
        assertEquals(LocalDateTime.of(2026, 9, 30, 17, 0), period.startUtc());
    }

    @Test
    void customRangeIsInclusiveOfTheLastDayAndValidated() {
        BusinessStatementService.Period period = BusinessStatementService.resolvePeriod(
                LocalDate.of(2026, 10, 3), LocalDate.of(2026, 10, 3), LocalDate.of(2026, 10, 5));
        assertEquals(Instant.parse("2026-10-02T17:00:00Z"), period.start());
        assertEquals(Instant.parse("2026-10-03T17:00:00Z"), period.end());

        assertThrows(BadRequestException.class, () -> BusinessStatementService.resolvePeriod(
                LocalDate.of(2026, 10, 5), LocalDate.of(2026, 10, 1), LocalDate.of(2026, 10, 5)));
        assertThrows(BadRequestException.class, () -> BusinessStatementService.resolvePeriod(
                LocalDate.of(2025, 1, 1), LocalDate.of(2026, 10, 1), LocalDate.of(2026, 10, 5)));
    }

    @Test
    void statementNumberIsDerivedFromPeriodAndOwner() {
        UUID owner = UUID.fromString("3f2a9c1b-0000-4000-8000-000000000000");
        assertEquals("BKDS-202609-3F2A9C1B",
                BusinessStatementService.statementNumber(owner, LocalDate.of(2026, 9, 1), LocalDate.of(2026, 9, 30)));
        assertEquals("BKDS-20260905-20260920-3F2A9C1B",
                BusinessStatementService.statementNumber(owner, LocalDate.of(2026, 9, 5), LocalDate.of(2026, 9, 20)));
    }

    // ── Dòng đơn ──

    @Test
    void prepaidDeliveredOrderSplitsSurchargesFromTheLockedQuoteAndMatchesTheLedger() {
        // Ví dụ F-16/F-17: 8 km, 18h, mưa vừa, cầu/cung 2, hạng Vàng → cước gốc 47.000, ưu đãi 2.400.
        Order order = order(OrderStatus.DELIVERED, "PREPAID", 47_000, 2_400, 0);
        order.setDeliveredAt(LocalDateTime.of(2026, 10, 3, 11, 0));
        PricingQuote quote = PricingQuote.builder().id(UUID.randomUUID()).shippingFee(money(47_000))
                .peakFee(money(13_000)).rainFee(money(3_000)).demandFee(money(5_000)).surgeFee(money(21_000)).build();
        unit(order, 0, ShipmentUnitStatus.DELIVERED, UUID.randomUUID());

        OrderLine line = BusinessStatementService.toLine(order, order.getShipmentUnits(), quote,
                ledger(44_600, 44_600, 0, 0, 0, 0), RETURN_FEE_RATE);

        assertMoney(26_000, line.getBaseFare());
        assertMoney(13_000, line.getPeakSurcharge());
        assertMoney(3_000, line.getRainSurcharge());
        assertMoney(5_000, line.getDemandSurcharge());
        assertMoney(47_000, line.getListPrice());
        assertMoney(2_400, line.getTierDiscount());
        assertMoney(44_600, line.getShippingFee());
        assertMoney(44_600, line.getWalletCharged());
        assertMoney(0, line.getStillHeld());
        assertEquals("BUSINESS_WALLET", line.getShippingFeePayer());
        assertEquals("Quận 1", line.getPickupDistrict());
        assertEquals("Quận 7", line.getDropoffDistrict());
        assertEquals("2026-10-03T11:00:00Z", line.getFinalizedAt());
        assertTrue(line.getFlags().isEmpty());
    }

    @Test
    void quoteThatDoesNotMatchTheOrderPriceIsNotUsedToGuessSurcharges() {
        Order order = order(OrderStatus.DELIVERED, "PREPAID", 30_000, 0, 0);
        PricingQuote stale = PricingQuote.builder().shippingFee(money(26_000)).peakFee(money(0)).build();

        OrderLine line = BusinessStatementService.toLine(order, List.of(), stale, ledger(30_000, 30_000, 0, 0, 0, 0), RETURN_FEE_RATE);

        assertNull(line.getBaseFare());
        assertNull(line.getPeakSurcharge());
        assertMoney(30_000, line.getListPrice());
    }

    @Test
    void voucherIsShownSeparatelyFromTheTierDiscount() {
        Order order = order(OrderStatus.DELIVERED, "PREPAID", 50_000, 2_500, 10_000);
        order.setLoyaltyVoucherCode("VEC-GOLD-01");

        OrderLine line = BusinessStatementService.toLine(order, List.of(), null, ledger(37_500, 37_500, 0, 0, 0, 0), RETURN_FEE_RATE);

        assertMoney(50_000, line.getListPrice());
        assertMoney(10_000, line.getVoucherDiscount());
        assertEquals("VEC-GOLD-01", line.getVoucherCode());
        assertMoney(37_500, line.getShippingFee());
        assertTrue(line.getFlags().isEmpty());
    }

    @Test
    void codDeliveredOrderIsPaidByRecipientAndCreditsTheCollectedGoodsValue() {
        Order order = order(OrderStatus.DELIVERED, "COD", 26_000, 0, 0);
        unit(order, 600_000, ShipmentUnitStatus.DELIVERED, UUID.randomUUID());
        unit(order, 200_000, ShipmentUnitStatus.DELIVERED, UUID.randomUUID());

        OrderLine line = BusinessStatementService.toLine(order, order.getShipmentUnits(), null,
                ledger(0, 0, 0, 800_000, 0, 0), RETURN_FEE_RATE);

        assertEquals("RECIPIENT", line.getShippingFeePayer());
        assertMoney(26_000, line.getRecipientPaidShippingFee());
        assertMoney(0, line.getWalletCharged());
        assertMoney(800_000, line.getCodCollected());
        assertMoney(800_000, line.getCodCredited());
        assertTrue(line.getFlags().isEmpty());
    }

    @Test
    void codRemittanceShortOfTheCollectedValueIsFlagged() {
        Order order = order(OrderStatus.DELIVERED, "COD", 26_000, 0, 0);
        unit(order, 500_000, ShipmentUnitStatus.DELIVERED, UUID.randomUUID());

        OrderLine line = BusinessStatementService.toLine(order, order.getShipmentUnits(), null,
                ledger(0, 0, 0, 300_000, 0, 0), RETURN_FEE_RATE);

        assertEquals(List.of("COD_CREDIT_MISMATCH"), line.getFlags());
    }

    @Test
    void failedCodDeliveryChargesShippingAndReturnFeeToTheWallet() {
        Order order = order(OrderStatus.RETURNED, "COD", 26_000, 0, 0);
        unit(order, 300_000, ShipmentUnitStatus.RETURNED, UUID.randomUUID());

        OrderLine line = BusinessStatementService.toLine(order, order.getShipmentUnits(), null,
                ledger(0, 0, 0, 0, 13_000, 26_000), RETURN_FEE_RATE);

        assertEquals("BUSINESS_WALLET", line.getShippingFeePayer());
        assertMoney(0, line.getRecipientPaidShippingFee());
        assertMoney(0, line.getCodCollected());
        assertMoney(39_000, line.getWalletCharged());
        assertTrue(line.getFlags().isEmpty());
    }

    @Test
    void returnedOrderWithoutReturnFeeIsFlagged() {
        Order order = order(OrderStatus.RETURNED, "PREPAID", 26_000, 0, 0);
        unit(order, 0, ShipmentUnitStatus.RETURNED, UUID.randomUUID()).setReturnCause(ReturnCause.DELIVERY_FAILED.name());

        OrderLine line = BusinessStatementService.toLine(order, order.getShipmentUnits(), null,
                ledger(26_000, 26_000, 0, 0, 0, 0), RETURN_FEE_RATE);

        assertEquals(List.of("RETURN_FEE_MISSING"), line.getFlags());
        assertTrue(BusinessStatementService.toLine(order, order.getShipmentUnits(), null,
                ledger(26_000, 26_000, 0, 0, 0, 0), BigDecimal.ZERO).getFlags().isEmpty());
    }

    @Test
    void returnAfterEnterpriseCancellationOwesNoReturnFee() {
        Order order = order(OrderStatus.RETURNED, "PREPAID", 26_000, 0, 0);
        unit(order, 0, ShipmentUnitStatus.RETURNED, UUID.randomUUID());

        OrderLine line = BusinessStatementService.toLine(order, order.getShipmentUnits(), null,
                ledger(26_000, 26_000, 0, 0, 0, 0), RETURN_FEE_RATE);

        assertTrue(line.getFlags().isEmpty());
    }

    @Test
    void canceledPrepaidOrderIsNotChargedAndMustBeFullyRefunded() {
        Order order = order(OrderStatus.CANCELED, "PREPAID", 30_000, 0, 0);
        unit(order, 0, ShipmentUnitStatus.CANCELED, null);

        OrderLine refunded = BusinessStatementService.toLine(order, order.getShipmentUnits(), null,
                ledger(30_000, 0, 30_000, 0, 0, 0), RETURN_FEE_RATE);
        assertEquals("NONE", refunded.getShippingFeePayer());
        assertMoney(0, refunded.getWalletCharged());
        assertTrue(refunded.getFlags().isEmpty());

        OrderLine stuck = BusinessStatementService.toLine(order, order.getShipmentUnits(), null,
                ledger(30_000, 0, 0, 0, 0, 0), RETURN_FEE_RATE);
        assertMoney(30_000, stuck.getStillHeld());
        assertEquals(List.of("PREPAID_STILL_HELD"), stuck.getFlags());
    }

    @Test
    void unitsCancelledBeforePickupAreRefundedNotCharged() {
        // Kiện 600.000 đã giao, kiện 200.000 huỷ khi chưa lên xe → hoàn 1/4 cước.
        Order order = order(OrderStatus.PARTIALLY_DELIVERED, "PREPAID", 20_000, 0, 0);
        order.setDeliveredAt(LocalDateTime.of(2026, 10, 4, 2, 0));
        unit(order, 600_000, ShipmentUnitStatus.DELIVERED, UUID.randomUUID());
        unit(order, 200_000, ShipmentUnitStatus.CANCELED, null);
        // Đơn PREPAID kiểu cũ: không thu tiền hàng (migration V17 đánh dấu đã thanh toán).
        order.getShipmentUnits().forEach(u -> u.getOrderItem().setGoodsPaid(true));

        assertMoney(5_000, BusinessStatementService.cancelledBeforePickupShare(order.getShipmentUnits(), money(20_000)));

        OrderLine line = BusinessStatementService.toLine(order, order.getShipmentUnits(), null,
                ledger(20_000, 15_000, 5_000, 0, 0, 0), RETURN_FEE_RATE);
        assertMoney(5_000, line.getCancelledBeforePickupShare());
        assertTrue(line.getFlags().isEmpty());

        OrderLine wrong = BusinessStatementService.toLine(order, order.getShipmentUnits(), null,
                ledger(20_000, 20_000, 0, 0, 0, 0), RETURN_FEE_RATE);
        assertEquals(List.of("PREPAID_SETTLEMENT_MISMATCH"), wrong.getFlags());
    }

    @Test
    void finalizedDateFallsBackToLastUpdateForReturnedAndCanceledOrders() {
        Order canceled = order(OrderStatus.CANCELED, "COD", 26_000, 0, 0);
        OrderLine line = BusinessStatementService.toLine(canceled, List.of(), null, null, RETURN_FEE_RATE);

        assertEquals("2026-10-03T09:30:00Z", line.getFinalizedAt());
        assertMoney(0, line.getWalletCharged());
        assertTrue(line.getFlags().isEmpty());
    }

    // ── Tổng & đối chiếu ──

    @Test
    void totalsExcludeCanceledFeesButKeepTheirLedgerAmounts() {
        Order delivered = order(OrderStatus.DELIVERED, "PREPAID", 30_000, 1_500, 0);
        Order canceled = order(OrderStatus.CANCELED, "PREPAID", 40_000, 0, 0);
        Order cod = order(OrderStatus.DELIVERED, "COD", 26_000, 0, 0);
        unit(cod, 100_000, ShipmentUnitStatus.DELIVERED, UUID.randomUUID());

        List<OrderLine> lines = List.of(
                BusinessStatementService.toLine(delivered, List.of(), null, ledger(28_500, 28_500, 0, 0, 0, 0), RETURN_FEE_RATE),
                BusinessStatementService.toLine(canceled, List.of(), null, ledger(40_000, 0, 40_000, 0, 0, 0), RETURN_FEE_RATE),
                BusinessStatementService.toLine(cod, cod.getShipmentUnits(), null, ledger(0, 0, 0, 100_000, 0, 0), RETURN_FEE_RATE));

        OrderTotals totals = BusinessStatementService.summarize(lines);

        assertEquals(3, totals.getOrders());
        assertEquals(2, totals.getDelivered());
        assertEquals(1, totals.getCanceled());
        assertEquals(0, totals.getFlaggedOrders());
        assertMoney(56_000, totals.getListPrice());
        assertMoney(1_500, totals.getTierDiscount());
        assertMoney(54_500, totals.getShippingFee());
        assertMoney(28_500, totals.getWalletCharged());
        assertMoney(40_000, totals.getPrepaidRefunded());
        assertMoney(26_000, totals.getRecipientPaidShippingFee());
        assertMoney(100_000, totals.getCodCollected());
        assertMoney(100_000, totals.getCodCredited());

        WalletStatementSection wallet = WalletStatementSection.builder()
                .categories(List.of(
                        WalletStatementSection.CategoryLine.builder().category("FEE_SETTLED").amount(money(28_500)).build(),
                        WalletStatementSection.CategoryLine.builder().category("FEE_REFUND").amount(money(40_000)).build(),
                        WalletStatementSection.CategoryLine.builder().category("COD_CREDIT").amount(money(150_000)).build()))
                .build();
        List<CrossCheckLine> crossCheck = BusinessStatementService.crossCheck(totals, wallet);
        CrossCheckLine codCredit = crossCheck.stream().filter(line -> line.getCategory().equals("COD_CREDIT")).findFirst().orElseThrow();
        assertMoney(100_000, codCredit.getFromOrders());
        assertMoney(150_000, codCredit.getFromWallet());
        assertMoney(50_000, codCredit.getDifference());
        CrossCheckLine settled = crossCheck.stream().filter(line -> line.getCategory().equals("FEE_SETTLED")).findFirst().orElseThrow();
        assertMoney(0, settled.getDifference());
    }
}
