package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.response.BusinessStatementResponse;
import fit.iuh.se.orderservice.dto.response.BusinessStatementResponse.CrossCheckLine;
import fit.iuh.se.orderservice.dto.response.BusinessStatementResponse.InProgressSummary;
import fit.iuh.se.orderservice.dto.response.BusinessStatementResponse.OrderLine;
import fit.iuh.se.orderservice.dto.response.BusinessStatementResponse.OrderTotals;
import fit.iuh.se.orderservice.dto.response.WalletStatementSection;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderContact;
import fit.iuh.se.orderservice.entities.PricingQuote;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ReturnCause;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.repositories.PricingQuoteRepository;
import fit.iuh.se.orderservice.service.impl.OrderServiceImpl;
import jakarta.persistence.EntityManager;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.time.temporal.TemporalAdjusters;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * Bảng kê đối soát ("phiếu đối soát") của MỘT chủ doanh nghiệp cho một kỳ.
 *
 * <p>Nguồn số liệu:
 * <ul>
 *   <li>Đơn, cước, phụ phí, ưu đãi, tiền thu hộ đã giao: order-service (bảng
 *       {@code orders}, {@code shipment_units}, {@code pricing_quotes}).</li>
 *   <li>Mọi khoản đã thực trừ / ghi có vào ví (tất toán, hoàn, phí hoàn, COD
 *       ghi có) và phần đối soát số dư: payment-service — nguồn duy nhất của sổ
 *       ví, hỏi nội bộ qua {@link WalletStatementClient}.</li>
 * </ul>
 * customerId luôn do controller khoá theo JWT (hoặc vai trò quản trị chỉ định).
 *
 * <p><b>Ngày chốt</b> (mốc đưa đơn vào kỳ): {@code deliveredAt} với đơn giao
 * xong / giao một phần đã chốt hết kiện; {@code updatedAt} với đơn hoàn hoặc
 * huỷ (chưa có cột riêng — cùng quy ước {@code coalesce(deliveredAt, updatedAt)}
 * mà xét hạng doanh nghiệp đang dùng). Đây cũng là lúc tất toán tiền giữ / thu
 * phí hoàn / chuyển COD, nên hai phần đơn và ví của bảng kê gần như cùng mốc.
 */
@Service
@RequiredArgsConstructor
public class BusinessStatementService {

    public static final ZoneId VIETNAM = ZoneId.of("Asia/Ho_Chi_Minh");
    static final int MAX_PERIOD_DAYS = 366;
    static final String DATE_BASIS = "FINALIZED_AT";

    static final String PAYER_WALLET = "BUSINESS_WALLET";
    static final String PAYER_RECIPIENT = "RECIPIENT";
    static final String PAYER_NONE = "NONE";

    static final String FLAG_STILL_HELD = "PREPAID_STILL_HELD";
    static final String FLAG_SETTLEMENT_MISMATCH = "PREPAID_SETTLEMENT_MISMATCH";
    static final String FLAG_COD_MISMATCH = "COD_CREDIT_MISMATCH";
    static final String FLAG_RETURN_FEE_MISSING = "RETURN_FEE_MISSING";

    /** Sai số cho phép khi so tiền đã chia tỉ lệ (làm tròn 2 chữ số). */
    private static final BigDecimal TOLERANCE = new BigDecimal("0.01");
    private static final int IN_CLAUSE_CHUNK = 1000;
    private static final DateTimeFormatter MONTH = DateTimeFormatter.ofPattern("yyyyMM");

    private static final Set<OrderStatus> FINAL_STATUSES =
            EnumSet.of(OrderStatus.DELIVERED, OrderStatus.RETURNED, OrderStatus.CANCELED);
    /** Không tính là "đang chạy": đã chốt, hoặc chưa tạo xong (chưa giữ tiền). */
    private static final Set<OrderStatus> NOT_IN_PROGRESS =
            EnumSet.of(OrderStatus.DELIVERED, OrderStatus.RETURNED, OrderStatus.CANCELED, OrderStatus.PAYMENT_PENDING);

    private final EntityManager entityManager;
    private final PricingQuoteRepository pricingQuoteRepository;
    private final WalletStatementClient walletStatementClient;

    @Value("${app.return-fee-rate:0.5}")
    private BigDecimal returnFeeRate;

    /** Kỳ đối soát đã chuẩn hoá: ngày theo lịch Việt Nam, mốc UTC [start, end). */
    public record Period(LocalDate fromDate, LocalDate toDate, Instant start, Instant end) {
        LocalDateTime startUtc() {
            return LocalDateTime.ofInstant(start, ZoneOffset.UTC);
        }

        LocalDateTime endUtc() {
            return LocalDateTime.ofInstant(end, ZoneOffset.UTC);
        }
    }

    @Transactional(readOnly = true)
    public BusinessStatementResponse build(UUID customerId, LocalDate fromDate, LocalDate toDate) {
        Objects.requireNonNull(customerId, "customerId");
        Instant now = Instant.now();
        Period period = resolvePeriod(fromDate, toDate, LocalDate.now(VIETNAM));

        List<Order> orders = loadFinalizedOrders(customerId, period);
        List<UUID> orderIds = orders.stream().map(Order::getId).toList();
        Map<UUID, List<ShipmentUnit>> unitsByOrder = loadUnits(orderIds);
        Map<UUID, PricingQuote> quotes = loadQuotes(orders);

        WalletStatementSection wallet = walletStatementClient.fetch(customerId, period.start(), period.end(), orderIds);
        Map<String, WalletStatementSection.OrderLedger> ledger = wallet.getOrderLedger();

        List<OrderLine> lines = new ArrayList<>(orders.size());
        for (Order order : orders) {
            lines.add(toLine(order, unitsByOrder.getOrDefault(order.getId(), List.of()),
                    order.getPricingQuoteId() != null ? quotes.get(order.getPricingQuoteId()) : null,
                    ledger.get(order.getId().toString()), returnFeeRate));
        }

        attachOrderCodes(customerId, wallet, lines);

        OrderTotals totals = summarize(lines);
        boolean periodClosed = !period.end().isAfter(now);
        List<String> warnings = new ArrayList<>();
        if (!wallet.isBalanced()) warnings.add("WALLET_NOT_BALANCED");
        if (totals.getFlaggedOrders() > 0) warnings.add("ORDER_FLAGS");
        if (!periodClosed) warnings.add("PERIOD_OPEN");

        return BusinessStatementResponse.builder()
                .statementNumber(statementNumber(customerId, period.fromDate(), period.toDate()))
                .customerId(customerId)
                .fromDate(period.fromDate())
                .toDate(period.toDate())
                .timeZone(VIETNAM.getId())
                .periodStart(period.start().toString())
                .periodEnd(period.end().toString())
                .generatedAt(now.toString())
                .periodClosed(periodClosed)
                .dateBasis(DATE_BASIS)
                .currency("VND")
                .orders(lines)
                .orderTotals(totals)
                .inProgress(loadInProgress(customerId, period))
                .wallet(wallet)
                .crossCheck(crossCheck(totals, wallet))
                .warnings(warnings)
                .build();
    }

    // ── Kỳ và số bảng kê ────────────────────────────────────────────────────

    /** Mặc định tháng dương lịch hiện tại; thiếu một đầu thì lấy trọn tháng của đầu còn lại. */
    static Period resolvePeriod(LocalDate fromDate, LocalDate toDate, LocalDate today) {
        LocalDate from = fromDate;
        LocalDate to = toDate;
        if (from == null && to == null) {
            from = today.withDayOfMonth(1);
            to = today.with(TemporalAdjusters.lastDayOfMonth());
        } else if (from == null) {
            from = to.withDayOfMonth(1);
        } else if (to == null) {
            to = from.with(TemporalAdjusters.lastDayOfMonth());
        }
        if (from.isAfter(to)) {
            throw new BadRequestException("Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.");
        }
        if (ChronoUnit.DAYS.between(from, to) + 1 > MAX_PERIOD_DAYS) {
            throw new BadRequestException("Kỳ đối soát tối đa " + MAX_PERIOD_DAYS + " ngày.");
        }
        return new Period(from, to,
                from.atStartOfDay(VIETNAM).toInstant(),
                to.plusDays(1).atStartOfDay(VIETNAM).toInstant());
    }

    /**
     * Số bảng kê suy ra, không cần bảng đánh số: {@code BKDS-yyyyMM-XXXXXXXX}
     * cho trọn một tháng, {@code BKDS-yyyyMMdd-yyyyMMdd-XXXXXXXX} cho khoảng
     * tuỳ chọn; XXXXXXXX là 8 ký tự đầu id chủ doanh nghiệp.
     */
    static String statementNumber(UUID customerId, LocalDate from, LocalDate to) {
        String owner = customerId.toString().replace("-", "").substring(0, 8).toUpperCase();
        boolean fullMonth = from.getDayOfMonth() == 1 && to.equals(from.with(TemporalAdjusters.lastDayOfMonth()));
        String period = fullMonth
                ? from.format(MONTH)
                : from.format(DateTimeFormatter.BASIC_ISO_DATE) + "-" + to.format(DateTimeFormatter.BASIC_ISO_DATE);
        return "BKDS-" + period + "-" + owner;
    }

    // ── Đọc dữ liệu ─────────────────────────────────────────────────────────

    private List<Order> loadFinalizedOrders(UUID customerId, Period period) {
        List<Order> rows = entityManager.createQuery("""
                        select o from Order o
                        left join fetch o.contact
                        left join fetch o.items
                        where o.customerId = :customerId
                          and (o.status in :finalStatuses
                               or (o.status = :partial and o.deliveredAt is not null))
                          and coalesce(o.deliveredAt, o.updatedAt) >= :from
                          and coalesce(o.deliveredAt, o.updatedAt) < :to
                        """, Order.class)
                .setParameter("customerId", customerId)
                .setParameter("finalStatuses", FINAL_STATUSES)
                .setParameter("partial", OrderStatus.PARTIALLY_DELIVERED)
                .setParameter("from", period.startUtc())
                .setParameter("to", period.endUtc())
                .getResultList();
        // Fetch join collection có thể nhân bản dòng gốc.
        Map<UUID, Order> unique = new LinkedHashMap<>();
        rows.forEach(order -> unique.putIfAbsent(order.getId(), order));
        List<Order> orders = new ArrayList<>(unique.values());
        orders.sort(Comparator.comparing(BusinessStatementService::finalizedAt, Comparator.nullsLast(Comparator.naturalOrder()))
                .thenComparing(Order::getOrderCode, Comparator.nullsLast(Comparator.naturalOrder())));
        return orders;
    }

    private Map<UUID, List<ShipmentUnit>> loadUnits(List<UUID> orderIds) {
        Map<UUID, List<ShipmentUnit>> byOrder = new HashMap<>();
        for (List<UUID> chunk : chunks(orderIds)) {
            entityManager.createQuery("""
                            select u from ShipmentUnit u
                            join fetch u.orderItem
                            where u.order.id in :ids
                            """, ShipmentUnit.class)
                    .setParameter("ids", chunk)
                    .getResultList()
                    .forEach(unit -> byOrder.computeIfAbsent(unit.getOrder().getId(), key -> new ArrayList<>()).add(unit));
        }
        return byOrder;
    }

    private Map<UUID, PricingQuote> loadQuotes(List<Order> orders) {
        List<UUID> quoteIds = orders.stream().map(Order::getPricingQuoteId).filter(Objects::nonNull).distinct().toList();
        if (quoteIds.isEmpty()) return Map.of();
        return pricingQuoteRepository.findAllById(quoteIds).stream()
                .collect(Collectors.toMap(PricingQuote::getId, Function.identity()));
    }

    private InProgressSummary loadInProgress(UUID customerId, Period period) {
        List<Object[]> rows = entityManager.createQuery("""
                        select o.paymentMethod, o.paymentStatus, o.finalAmount from Order o
                        where o.customerId = :customerId
                          and o.createdAt < :to
                          and o.status not in :notInProgress
                          and not (o.status = :partial and o.deliveredAt is not null)
                        """, Object[].class)
                .setParameter("customerId", customerId)
                .setParameter("to", period.endUtc())
                .setParameter("notInProgress", NOT_IN_PROGRESS)
                .setParameter("partial", OrderStatus.PARTIALLY_DELIVERED)
                .getResultList();
        BigDecimal prepaid = BigDecimal.ZERO;
        for (Object[] row : rows) {
            if ("PREPAID".equals(row[0]) && "HELD".equals(row[1]) && row[2] instanceof BigDecimal amount) {
                prepaid = prepaid.add(amount);
            }
        }
        return InProgressSummary.builder().orders(rows.size()).prepaidAmount(prepaid).build();
    }

    /** Gắn mã đơn vào từng biến động ví — chỉ đơn của chính doanh nghiệp này. */
    private void attachOrderCodes(UUID customerId, WalletStatementSection wallet, List<OrderLine> lines) {
        Map<String, String> codes = new HashMap<>();
        lines.forEach(line -> codes.put(line.getOrderId().toString(), line.getOrderCode()));
        Set<UUID> missing = new LinkedHashSet<>();
        for (WalletStatementSection.Movement movement : wallet.getMovements()) {
            String orderId = movement.getOrderId();
            if (orderId != null && !codes.containsKey(orderId)) {
                parseUuid(orderId).ifPresent(missing::add);
            }
        }
        for (List<UUID> chunk : chunks(new ArrayList<>(missing))) {
            entityManager.createQuery("""
                            select o.id, o.orderCode from Order o
                            where o.customerId = :customerId and o.id in :ids
                            """, Object[].class)
                    .setParameter("customerId", customerId)
                    .setParameter("ids", chunk)
                    .getResultList()
                    .forEach(row -> codes.put(row[0].toString(), (String) row[1]));
        }
        wallet.getMovements().forEach(movement -> {
            if (movement.getOrderId() != null) {
                movement.setOrderCode(codes.get(movement.getOrderId()));
            }
        });
    }

    // ── Tính một dòng đơn ───────────────────────────────────────────────────

    static OrderLine toLine(Order order, List<ShipmentUnit> units, PricingQuote quote,
                            WalletStatementSection.OrderLedger ledger, BigDecimal returnFeeRate) {
        OrderStatus status = order.getStatus();
        boolean canceled = status == OrderStatus.CANCELED;
        boolean cod = "COD".equalsIgnoreCase(order.getPaymentMethod());
        boolean prepaid = "PREPAID".equalsIgnoreCase(order.getPaymentMethod());

        BigDecimal shippingFee = nz(order.getShippingFee());
        BigDecimal tierDiscount = nz(order.getTierDiscountAmount());
        BigDecimal voucherDiscount = nz(order.getLoyaltyVoucherAmount());
        BigDecimal listPrice = order.getBaseShippingFee() != null
                ? order.getBaseShippingFee()
                : shippingFee.add(tierDiscount).add(voucherDiscount);

        // Tách phụ phí theo báo giá đã chốt cho đơn (pricing_quotes), chỉ khi
        // báo giá khớp đúng cước gốc của đơn — không khớp thì không đoán.
        BigDecimal peak = null;
        BigDecimal rain = null;
        BigDecimal demand = null;
        BigDecimal baseFare = null;
        if (quote != null && quote.getShippingFee() != null && quote.getShippingFee().compareTo(listPrice) == 0) {
            boolean split = quote.getPeakFee() != null || quote.getRainFee() != null || quote.getDemandFee() != null;
            if (split || nz(quote.getSurgeFee()).signum() == 0) {
                peak = nz(quote.getPeakFee());
                rain = nz(quote.getRainFee());
                demand = nz(quote.getDemandFee());
                baseFare = listPrice.subtract(peak).subtract(rain).subtract(demand);
            }
        }

        BigDecimal cancelledShare = canceled ? BigDecimal.ZERO : cancelledBeforePickupShare(units, shippingFee);

        WalletStatementSection.OrderLedger book = ledger != null ? ledger : new WalletStatementSection.OrderLedger();
        BigDecimal held = nz(book.getHeld());
        BigDecimal settled = nz(book.getSettled());
        BigDecimal refunded = nz(book.getRefunded());
        BigDecimal failedDeliveryFee = nz(book.getFailedDeliveryFee());
        BigDecimal returnFee = nz(book.getReturnFee());
        BigDecimal codCredited = nz(book.getCodCredited());
        BigDecimal stillHeld = held.subtract(settled).subtract(refunded);

        // Tiền hàng tài xế thu hộ: kiện đã giao và chưa "Đã thanh toán", ở cả đơn
        // COD lẫn PREPAID (paymentMethod chỉ còn quyết định ai trả phí ship).
        BigDecimal codCollected = units.isEmpty()
                ? (status == OrderStatus.DELIVERED ? GoodsCollection.computeTotalCodValue(order) : BigDecimal.ZERO)
                : units.stream()
                        .filter(unit -> unit.getStatus() == ShipmentUnitStatus.DELIVERED)
                        .map(GoodsCollection::codValue)
                        .reduce(BigDecimal.ZERO, BigDecimal::add);

        String payer = canceled ? PAYER_NONE
                : prepaid || (cod && status == OrderStatus.RETURNED) ? PAYER_WALLET
                : cod ? PAYER_RECIPIENT : PAYER_WALLET;
        BigDecimal recipientPaid = BigDecimal.ZERO;
        if (cod && (status == OrderStatus.DELIVERED || status == OrderStatus.PARTIALLY_DELIVERED)) {
            recipientPaid = shippingFee.subtract(cancelledShare).subtract(failedDeliveryFee).max(BigDecimal.ZERO);
        }

        List<String> flags = new ArrayList<>();
        if (stillHeld.signum() != 0) {
            flags.add(FLAG_STILL_HELD);
        }
        if (prepaid) {
            BigDecimal expectedSettled = canceled ? BigDecimal.ZERO : shippingFee.subtract(cancelledShare);
            if (settled.subtract(expectedSettled).abs().compareTo(TOLERANCE) > 0) {
                flags.add(FLAG_SETTLEMENT_MISMATCH);
            }
        }
        if ((cod || codCollected.signum() > 0) && codCollected.subtract(codCredited).abs().compareTo(TOLERANCE) > 0) {
            flags.add(FLAG_COD_MISMATCH);
        }
        // Chỉ hoàn vì không có người nhận mới thu phí hoàn; hoàn vì doanh nghiệp
        // huỷ là dịch vụ hỗ trợ (xem FleetEventListener#failedDelivery).
        String failed = ReturnCause.DELIVERY_FAILED.name();
        boolean hasReturnedUnits = units.isEmpty()
                ? status == OrderStatus.RETURNED && failed.equals(order.getReturnCause())
                : units.stream().anyMatch(unit -> unit.getStatus() == ShipmentUnitStatus.RETURNED
                        && failed.equals(unit.getReturnCause()));
        if (hasReturnedUnits && shippingFee.signum() > 0 && returnFee.signum() == 0
                && returnFeeRate != null && returnFeeRate.signum() > 0) {
            flags.add(FLAG_RETURN_FEE_MISSING);
        }

        OrderContact contact = order.getContact();
        return OrderLine.builder()
                .orderId(order.getId())
                .orderCode(order.getOrderCode())
                .createdAt(toInstantString(order.getCreatedAt()))
                .finalizedAt(toInstantString(finalizedAt(order)))
                .status(status != null ? status.name() : null)
                .serviceType(order.getServiceType() != null ? order.getServiceType().name() : null)
                .paymentMethod(order.getPaymentMethod())
                .paymentStatus(order.getPaymentStatus())
                .pickupDistrict(contact != null ? trimToNull(contact.getSenderDistrict()) : null)
                .dropoffDistrict(contact != null ? trimToNull(contact.getReceiverDistrict()) : null)
                .units(units.size())
                .baseFare(baseFare)
                .peakSurcharge(peak)
                .rainSurcharge(rain)
                .demandSurcharge(demand)
                .listPrice(listPrice)
                .tierDiscount(tierDiscount)
                .voucherDiscount(voucherDiscount)
                .voucherCode(order.getLoyaltyVoucherCode())
                .shippingFee(shippingFee)
                .cancelledBeforePickupShare(cancelledShare)
                .shippingFeePayer(payer)
                .recipientPaidShippingFee(recipientPaid)
                .prepaidHeld(held)
                .prepaidSettled(settled)
                .prepaidRefunded(refunded)
                .failedDeliveryFee(failedDeliveryFee)
                .returnFee(returnFee)
                .walletCharged(settled.add(failedDeliveryFee).add(returnFee))
                .stillHeld(stillHeld)
                .codCollected(codCollected)
                .codCredited(codCredited)
                .flags(flags)
                .build();
    }

    /**
     * Phần cước của kiện doanh nghiệp huỷ trước khi lên xe (không ai chở) — giống
     * hệt FleetEventListener#cancelledBeforePickupShare: chia theo giá trị khai
     * báo, không khai giá trị thì theo số kiện. Phần này được hoàn, không tính phí.
     */
    static BigDecimal cancelledBeforePickupShare(List<ShipmentUnit> units, BigDecimal amount) {
        if (units == null || units.isEmpty() || amount == null
                || units.stream().noneMatch(unit -> unit.getDriverId() != null)) {
            return BigDecimal.ZERO;
        }
        List<ShipmentUnit> unowned = units.stream()
                .filter(unit -> unit.getDriverId() == null && unit.getStatus() == ShipmentUnitStatus.CANCELED)
                .toList();
        if (unowned.isEmpty()) {
            return BigDecimal.ZERO;
        }
        BigDecimal total = units.stream().map(BusinessStatementService::declaredValueOf)
                .reduce(BigDecimal.ZERO, BigDecimal::add);
        if (total.signum() > 0) {
            BigDecimal unownedValue = unowned.stream().map(BusinessStatementService::declaredValueOf)
                    .reduce(BigDecimal.ZERO, BigDecimal::add);
            return amount.multiply(unownedValue).divide(total, 2, RoundingMode.HALF_UP);
        }
        return amount.multiply(BigDecimal.valueOf(unowned.size()))
                .divide(BigDecimal.valueOf(units.size()), 2, RoundingMode.HALF_UP);
    }

    // ── Tổng hợp ────────────────────────────────────────────────────────────

    static OrderTotals summarize(List<OrderLine> lines) {
        OrderTotals totals = OrderTotals.builder()
                .baseFare(BigDecimal.ZERO).peakSurcharge(BigDecimal.ZERO).rainSurcharge(BigDecimal.ZERO)
                .demandSurcharge(BigDecimal.ZERO).listPrice(BigDecimal.ZERO).tierDiscount(BigDecimal.ZERO)
                .voucherDiscount(BigDecimal.ZERO).shippingFee(BigDecimal.ZERO).recipientPaidShippingFee(BigDecimal.ZERO)
                .prepaidSettled(BigDecimal.ZERO).prepaidRefunded(BigDecimal.ZERO).failedDeliveryFee(BigDecimal.ZERO)
                .returnFee(BigDecimal.ZERO).walletCharged(BigDecimal.ZERO).stillHeld(BigDecimal.ZERO)
                .codCollected(BigDecimal.ZERO).codCredited(BigDecimal.ZERO)
                .build();
        for (OrderLine line : lines) {
            totals.setOrders(totals.getOrders() + 1);
            switch (line.getStatus() == null ? "" : line.getStatus()) {
                case "DELIVERED" -> totals.setDelivered(totals.getDelivered() + 1);
                case "PARTIALLY_DELIVERED" -> totals.setPartiallyDelivered(totals.getPartiallyDelivered() + 1);
                case "RETURNED" -> totals.setReturned(totals.getReturned() + 1);
                case "CANCELED" -> totals.setCanceled(totals.getCanceled() + 1);
                default -> { }
            }
            if (line.getFlags() != null && !line.getFlags().isEmpty()) {
                totals.setFlaggedOrders(totals.getFlaggedOrders() + 1);
            }
            if (!"CANCELED".equals(line.getStatus())) {
                totals.setBaseFare(totals.getBaseFare().add(nz(line.getBaseFare())));
                totals.setPeakSurcharge(totals.getPeakSurcharge().add(nz(line.getPeakSurcharge())));
                totals.setRainSurcharge(totals.getRainSurcharge().add(nz(line.getRainSurcharge())));
                totals.setDemandSurcharge(totals.getDemandSurcharge().add(nz(line.getDemandSurcharge())));
                totals.setListPrice(totals.getListPrice().add(nz(line.getListPrice())));
                totals.setTierDiscount(totals.getTierDiscount().add(nz(line.getTierDiscount())));
                totals.setVoucherDiscount(totals.getVoucherDiscount().add(nz(line.getVoucherDiscount())));
                totals.setShippingFee(totals.getShippingFee().add(nz(line.getShippingFee())));
            }
            totals.setRecipientPaidShippingFee(totals.getRecipientPaidShippingFee().add(nz(line.getRecipientPaidShippingFee())));
            totals.setPrepaidSettled(totals.getPrepaidSettled().add(nz(line.getPrepaidSettled())));
            totals.setPrepaidRefunded(totals.getPrepaidRefunded().add(nz(line.getPrepaidRefunded())));
            totals.setFailedDeliveryFee(totals.getFailedDeliveryFee().add(nz(line.getFailedDeliveryFee())));
            totals.setReturnFee(totals.getReturnFee().add(nz(line.getReturnFee())));
            totals.setWalletCharged(totals.getWalletCharged().add(nz(line.getWalletCharged())));
            totals.setStillHeld(totals.getStillHeld().add(nz(line.getStillHeld())));
            totals.setCodCollected(totals.getCodCollected().add(nz(line.getCodCollected())));
            totals.setCodCredited(totals.getCodCredited().add(nz(line.getCodCredited())));
        }
        return totals;
    }

    /**
     * Tổng sổ ví theo đơn của các đơn trong bảng kê so với phát sinh ví cùng
     * loại trong kỳ. Lệch là bình thường khi tiền của đơn ghi sổ khác kỳ với
     * ngày chốt (giữ tiền lúc tạo đơn, khách chuyển khoản COD trước khi chốt...)
     * hoặc phát sinh thuộc đơn chưa chốt — chỉ để tham khảo, không phải lỗi.
     */
    static List<CrossCheckLine> crossCheck(OrderTotals totals, WalletStatementSection wallet) {
        Map<String, BigDecimal> walletAmounts = new HashMap<>();
        if (wallet.getCategories() != null) {
            wallet.getCategories().forEach(line -> walletAmounts.put(line.getCategory(), nz(line.getAmount())));
        }
        Map<String, BigDecimal> fromOrders = new LinkedHashMap<>();
        fromOrders.put("FEE_SETTLED", totals.getPrepaidSettled());
        fromOrders.put("FEE_REFUND", totals.getPrepaidRefunded());
        fromOrders.put("FAILED_DELIVERY_FEE", totals.getFailedDeliveryFee());
        fromOrders.put("RETURN_FEE", totals.getReturnFee());
        fromOrders.put("COD_CREDIT", totals.getCodCredited());
        List<CrossCheckLine> lines = new ArrayList<>();
        fromOrders.forEach((category, orderAmount) -> {
            BigDecimal walletAmount = walletAmounts.getOrDefault(category, BigDecimal.ZERO);
            lines.add(CrossCheckLine.builder()
                    .category(category)
                    .fromOrders(orderAmount)
                    .fromWallet(walletAmount)
                    .difference(walletAmount.subtract(orderAmount))
                    .build());
        });
        return lines;
    }

    // ── Tiện ích ────────────────────────────────────────────────────────────

    /** Ngày chốt — cùng biểu thức với điều kiện lọc kỳ trong {@link #loadFinalizedOrders}. */
    static LocalDateTime finalizedAt(Order order) {
        return order.getDeliveredAt() != null ? order.getDeliveredAt() : order.getUpdatedAt();
    }

    private static BigDecimal declaredValueOf(ShipmentUnit unit) {
        return unit.getOrderItem() != null && unit.getOrderItem().getDeclaredValue() != null
                ? unit.getOrderItem().getDeclaredValue()
                : BigDecimal.ZERO;
    }

    private static <T> List<List<T>> chunks(List<T> values) {
        List<List<T>> chunks = new ArrayList<>();
        for (int start = 0; start < values.size(); start += IN_CLAUSE_CHUNK) {
            chunks.add(values.subList(start, Math.min(values.size(), start + IN_CLAUSE_CHUNK)));
        }
        return chunks;
    }

    private static java.util.Optional<UUID> parseUuid(String value) {
        try {
            return java.util.Optional.of(UUID.fromString(value));
        } catch (IllegalArgumentException ex) {
            return java.util.Optional.empty();
        }
    }

    /** LocalDateTime của order-service là giờ UTC (JVM cố định UTC — xem OrderServiceApplication). */
    private static String toInstantString(LocalDateTime utc) {
        return utc != null ? utc.toInstant(ZoneOffset.UTC).toString() : null;
    }

    private static String trimToNull(String value) {
        if (value == null) return null;
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private static BigDecimal nz(BigDecimal value) {
        return value != null ? value : BigDecimal.ZERO;
    }
}
