package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * Dựng phần "đối soát ví" của bảng kê đối soát doanh nghiệp từ sổ
 * {@code payment_transactions}. Hàm thuần (không đụng DB) để test được từng
 * con số.
 *
 * <p><b>Hai ngăn tiền.</b> Ví doanh nghiệp có {@code balance} (khả dụng) và
 * {@code holdBalance} (đang giữ: phí ship đơn trả trước chưa tất toán, lệnh rút
 * chờ duyệt). Mỗi bút toán được quy về một hoặc hai "biến động" tác động lên
 * từng ngăn, theo đúng cách code ghi sổ hiện nay:
 * <pre>
 *   DEPOSIT SUCCESS                      khả dụng +a                         (WalletService#processSepayDeposit)
 *   PAYMENT PENDING  (giữ phí ship)      khả dụng −a, đang giữ +a            (PrepaidHoldService, WalletService#holdFunds)
 *   PAYMENT SUCCESS  (tất toán)          đang giữ −a                         (WalletService#releaseFunds SETTLE)
 *   REFUND SUCCESS   (hoàn phí ship)     đang giữ −a, khả dụng +a            (WalletService#releaseFunds REFUND)
 *   COD_REMITTANCE_TO_BUSINESS SUCCESS   khả dụng +a, tại updatedAt          (CodSettlementService: dòng PENDING được sửa thành SUCCESS lúc tiền về)
 *   SHIPPING_FEE_CHARGE / RETURN_FEE_CHARGE SUCCESS  khả dụng −a             (WalletService#chargeBusiness, được phép âm)
 *   WITHDRAWAL (mọi trạng thái)          tạo lệnh: khả dụng −a, đang giữ +a   (createdAt)
 *     … SUCCESS                          duyệt:   đang giữ −a                 (updatedAt — bút toán được sửa tại chỗ)
 *     … CANCELLED                        từ chối: đang giữ −a, khả dụng +a    (updatedAt)
 * </pre>
 * Loại khác (bút toán của tài xế, PENDING/CANCELLED của COD...) không làm đổi
 * số dư doanh nghiệp: COD PENDING/CANCELLED bị bỏ qua, loại lạ được đếm vào
 * {@link Category#OTHER} để còn hiện ra.
 *
 * <p><b>Đối soát.</b> Không có bản chụp số dư theo ngày, nên số dư đầu kỳ được
 * tính bằng cách cộng dồn sổ từ bút toán đầu tiên, còn số dư cuối kỳ được tính
 * lùi từ số dư ví THẬT hiện tại (trừ ngược các biến động sau kỳ). Nếu sổ đầy đủ
 * thì {@code đầu kỳ + phát sinh = cuối kỳ}; lệch nghĩa là số dư từng bị đổi
 * không qua sổ (vd. endpoint demo đặt số dư thẳng) hoặc bị ghi đè do tranh chấp.
 *
 * <p>Các bút toán có {@code balanceBefore} (giữ phí ship, nhận COD, thu phí
 * hoàn, tạo lệnh rút) là bản chụp số dư khả dụng ngay trước khi ghi: nếu số cộng
 * dồn khác bản chụp, phần chênh được ghi thành một biến động
 * {@link Category#UNRECORDED_ADJUSTMENT} tại thời điểm phát hiện — nhờ vậy một
 * lần chỉnh tay từ xa xưa không làm lệch bảng kê của mọi kỳ sau đó.
 */
public final class WalletStatementCalculator {

    private WalletStatementCalculator() {
    }

    /** Mốc thời gian cho bút toán cũ không có createdAt: coi như xảy ra trước mọi kỳ. */
    static final LocalDateTime EPOCH = LocalDateTime.of(1970, 1, 1, 0, 0);

    public enum Category {
        TOP_UP,
        PREPAID_HOLD,
        FEE_SETTLED,
        FEE_REFUND,
        COD_CREDIT,
        FAILED_DELIVERY_FEE,
        RETURN_FEE,
        WITHDRAWAL_REQUEST,
        WITHDRAWAL_PAID,
        WITHDRAWAL_RETURNED,
        UNRECORDED_ADJUSTMENT,
        OTHER
    }

    /** Các loại bút toán mà bảng kê biết cách quy đổi; loại khác vào OTHER. */
    private static final Set<TransactionType> BUSINESS_TYPES = Set.of(
            TransactionType.DEPOSIT, TransactionType.PAYMENT, TransactionType.REFUND,
            TransactionType.COD_REMITTANCE_TO_BUSINESS, TransactionType.SHIPPING_FEE_CHARGE,
            TransactionType.RETURN_FEE_CHARGE, TransactionType.WITHDRAWAL);

    /** Một dòng sổ, tách khỏi entity để test không cần JPA. */
    public record Entry(Long id, TransactionType type, TransactionStatus status, BigDecimal amount,
                        LocalDateTime createdAt, LocalDateTime updatedAt, BigDecimal balanceBefore,
                        String orderId, String description, String referenceCode) {

        public static Entry of(PaymentTransaction tx) {
            return new Entry(tx.getId(), tx.getTransactionType(), tx.getStatus(), tx.getAmount(),
                    tx.getCreatedAt(), tx.getUpdatedAt(), tx.getBalanceBefore(), tx.getOrderId(),
                    tx.getDescription(), tx.getReferenceCode());
        }
    }

    /**
     * Một biến động số dư. {@code snapshotBefore} là số dư khả dụng mà nơi ghi
     * sổ đã chụp ngay trước biến động này (null nếu không có).
     */
    public record Event(Long transactionId, Category category, LocalDateTime at, BigDecimal amount,
                        BigDecimal availableDelta, BigDecimal heldDelta, BigDecimal snapshotBefore,
                        TransactionType transactionType, TransactionStatus status, String orderId,
                        String description, String referenceCode) {

        public BigDecimal totalDelta() {
            return availableDelta.add(heldDelta);
        }
    }

    public record Balances(BigDecimal available, BigDecimal held) {
        public static final Balances ZERO = new Balances(BigDecimal.ZERO, BigDecimal.ZERO);

        public BigDecimal total() {
            return available.add(held);
        }

        Balances plus(BigDecimal availableDelta, BigDecimal heldDelta) {
            return new Balances(available.add(availableDelta), held.add(heldDelta));
        }

        Balances minus(Balances other) {
            return new Balances(available.subtract(other.available), held.subtract(other.held));
        }

        boolean isZero() {
            return available.signum() == 0 && held.signum() == 0;
        }
    }

    public record CategoryTotal(Category category, int count, BigDecimal amount,
                                BigDecimal availableDelta, BigDecimal heldDelta) {
        public BigDecimal totalDelta() {
            return availableDelta.add(heldDelta);
        }
    }

    /** Tổng các khoản sổ ghi cho một đơn trên ví này (mọi thời điểm, không giới hạn kỳ). */
    public record OrderLedger(BigDecimal held, BigDecimal settled, BigDecimal refunded, BigDecimal codCredited,
                              BigDecimal returnFee, BigDecimal failedDeliveryFee) {
        static final OrderLedger EMPTY = new OrderLedger(BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.ZERO,
                BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.ZERO);

        OrderLedger add(Category category, BigDecimal amount) {
            return switch (category) {
                case PREPAID_HOLD -> new OrderLedger(held.add(amount), settled, refunded, codCredited, returnFee, failedDeliveryFee);
                case FEE_SETTLED -> new OrderLedger(held, settled.add(amount), refunded, codCredited, returnFee, failedDeliveryFee);
                case FEE_REFUND -> new OrderLedger(held, settled, refunded.add(amount), codCredited, returnFee, failedDeliveryFee);
                case COD_CREDIT -> new OrderLedger(held, settled, refunded, codCredited.add(amount), returnFee, failedDeliveryFee);
                case RETURN_FEE -> new OrderLedger(held, settled, refunded, codCredited, returnFee.add(amount), failedDeliveryFee);
                case FAILED_DELIVERY_FEE -> new OrderLedger(held, settled, refunded, codCredited, returnFee, failedDeliveryFee.add(amount));
                default -> this;
            };
        }
    }

    public record Result(Balances opening,
                         Balances ledgerClosing,
                         Balances walletClosing,
                         Balances currentWallet,
                         Balances difference,
                         BigDecimal unrecordedAdjustments,
                         List<CategoryTotal> categories,
                         List<Event> periodEvents,
                         Map<String, OrderLedger> orderLedger) {

        /** Đầu kỳ + phát sinh = cuối kỳ theo ví thật, và không có biến động nào không chứng từ trong kỳ. */
        public boolean balanced() {
            return difference.isZero() && unrecordedAdjustments.signum() == 0;
        }
    }

    /** Quy một dòng sổ thành các biến động số dư (0, 1 hoặc 2). */
    static List<Event> toEvents(Entry entry) {
        BigDecimal amount = entry.amount() != null ? entry.amount() : BigDecimal.ZERO;
        LocalDateTime created = entry.createdAt() != null ? entry.createdAt() : EPOCH;
        LocalDateTime updated = entry.updatedAt() != null ? entry.updatedAt() : created;
        TransactionStatus status = entry.status();
        TransactionType type = entry.type();
        BigDecimal zero = BigDecimal.ZERO;
        BigDecimal neg = amount.negate();

        if (type == null || !BUSINESS_TYPES.contains(type)) {
            return List.of(event(entry, Category.OTHER, created, amount, zero, zero, null));
        }
        if (status == null) {
            // Cột status NOT NULL — dòng như vậy không thể do code hiện tại ghi ra.
            return List.of(event(entry, Category.OTHER, created, amount, zero, zero, null));
        }
        return switch (type) {
            case DEPOSIT -> status == TransactionStatus.SUCCESS
                    ? List.of(event(entry, Category.TOP_UP, created, amount, amount, zero, null))
                    : List.of();
            case PAYMENT -> switch (status) {
                case PENDING -> List.of(event(entry, Category.PREPAID_HOLD, created, amount, neg, amount, entry.balanceBefore()));
                case SUCCESS -> List.of(event(entry, Category.FEE_SETTLED, created, amount, zero, neg, null));
                default -> List.of();
            };
            case REFUND -> status == TransactionStatus.SUCCESS
                    ? List.of(event(entry, Category.FEE_REFUND, created, amount, amount, neg, null))
                    : List.of();
            case COD_REMITTANCE_TO_BUSINESS -> status == TransactionStatus.SUCCESS
                    ? List.of(event(entry, Category.COD_CREDIT, updated, amount, amount, zero, entry.balanceBefore()))
                    : List.of();
            case SHIPPING_FEE_CHARGE -> status == TransactionStatus.SUCCESS
                    ? List.of(event(entry, Category.FAILED_DELIVERY_FEE, created, amount, neg, zero, entry.balanceBefore()))
                    : List.of();
            case RETURN_FEE_CHARGE -> status == TransactionStatus.SUCCESS
                    ? List.of(event(entry, Category.RETURN_FEE, created, amount, neg, zero, entry.balanceBefore()))
                    : List.of();
            case WITHDRAWAL -> {
                if (status == TransactionStatus.FAILED || status == TransactionStatus.NEEDS_REVIEW) {
                    yield List.of();
                }
                List<Event> events = new ArrayList<>(2);
                events.add(event(entry, Category.WITHDRAWAL_REQUEST, created, amount, neg, amount, entry.balanceBefore()));
                if (status == TransactionStatus.SUCCESS) {
                    events.add(event(entry, Category.WITHDRAWAL_PAID, updated, amount, zero, neg, null));
                } else if (status == TransactionStatus.CANCELLED) {
                    events.add(event(entry, Category.WITHDRAWAL_RETURNED, updated, amount, amount, neg, null));
                }
                yield events;
            }
            default -> List.of(event(entry, Category.OTHER, created, amount, zero, zero, null));
        };
    }

    private static Event event(Entry entry, Category category, LocalDateTime at, BigDecimal amount,
                               BigDecimal availableDelta, BigDecimal heldDelta, BigDecimal snapshotBefore) {
        return new Event(entry.id(), category, at, amount, availableDelta, heldDelta, snapshotBefore,
                entry.type(), entry.status(), entry.orderId(), entry.description(), entry.referenceCode());
    }

    /**
     * @param entries         mọi bút toán của ví (không lọc theo kỳ — cần để cộng dồn đầu kỳ)
     * @param currentWallet   số dư thật của ví lúc lập bảng kê
     * @param from            đầu kỳ (gồm)
     * @param to              cuối kỳ (không gồm)
     * @param orderIds        các đơn cần tổng hợp sổ theo đơn; null = không cần
     */
    public static Result compute(Collection<Entry> entries, Balances currentWallet,
                                 LocalDateTime from, LocalDateTime to, Collection<String> orderIds) {
        Objects.requireNonNull(from, "from");
        Objects.requireNonNull(to, "to");

        List<Event> events = new ArrayList<>();
        for (Entry entry : entries) {
            events.addAll(toEvents(entry));
        }
        // Bút toán cùng thời điểm giữ theo thứ tự id (thứ tự chèn). Cùng một
        // dòng sinh 2 biến động (lệnh rút) thì mốc tạo luôn trước mốc duyệt.
        events.sort(Comparator.comparing(Event::at)
                .thenComparing(Event::transactionId, Comparator.nullsFirst(Comparator.naturalOrder())));

        // Cộng dồn từ đầu sổ, chèn điều chỉnh khi bản chụp số dư không khớp.
        List<Event> timeline = new ArrayList<>(events.size());
        BigDecimal available = BigDecimal.ZERO;
        for (Event event : events) {
            if (event.snapshotBefore() != null && event.snapshotBefore().compareTo(available) != 0) {
                BigDecimal gap = event.snapshotBefore().subtract(available);
                timeline.add(new Event(event.transactionId(), Category.UNRECORDED_ADJUSTMENT, event.at(), gap.abs(),
                        gap, BigDecimal.ZERO, null, event.transactionType(), event.status(), null,
                        "Số dư khả dụng trước bút toán này là " + event.snapshotBefore().toPlainString()
                                + " nhưng sổ cộng dồn ra " + available.toPlainString(),
                        event.referenceCode()));
                available = event.snapshotBefore();
            }
            timeline.add(event);
            available = available.add(event.availableDelta());
        }

        Balances opening = Balances.ZERO;
        Balances movements = Balances.ZERO;
        Balances after = Balances.ZERO;
        BigDecimal adjustments = BigDecimal.ZERO;
        List<Event> periodEvents = new ArrayList<>();
        Map<Category, CategoryTotal> totals = new EnumMap<>(Category.class);
        for (Category category : Category.values()) {
            totals.put(category, new CategoryTotal(category, 0, BigDecimal.ZERO, BigDecimal.ZERO, BigDecimal.ZERO));
        }

        for (Event event : timeline) {
            if (event.at().isBefore(from)) {
                opening = opening.plus(event.availableDelta(), event.heldDelta());
            } else if (event.at().isBefore(to)) {
                movements = movements.plus(event.availableDelta(), event.heldDelta());
                periodEvents.add(event);
                CategoryTotal current = totals.get(event.category());
                totals.put(event.category(), new CategoryTotal(event.category(), current.count() + 1,
                        current.amount().add(event.amount()),
                        current.availableDelta().add(event.availableDelta()),
                        current.heldDelta().add(event.heldDelta())));
                if (event.category() == Category.UNRECORDED_ADJUSTMENT) {
                    adjustments = adjustments.add(event.availableDelta());
                }
            } else {
                after = after.plus(event.availableDelta(), event.heldDelta());
            }
        }

        Balances ledgerClosing = opening.plus(movements.available(), movements.held());
        Balances walletClosing = currentWallet.minus(after);
        Balances difference = walletClosing.minus(ledgerClosing);

        Map<String, OrderLedger> orderLedger = new LinkedHashMap<>();
        if (orderIds != null) {
            for (String orderId : orderIds) {
                if (orderId != null) {
                    orderLedger.put(orderId, OrderLedger.EMPTY);
                }
            }
            for (Event event : timeline) {
                if (event.orderId() != null && orderLedger.containsKey(event.orderId())) {
                    orderLedger.computeIfPresent(event.orderId(), (key, ledger) -> ledger.add(event.category(), event.amount()));
                }
            }
        }

        return new Result(opening, ledgerClosing, walletClosing, currentWallet, difference, adjustments,
                new ArrayList<>(totals.values()), periodEvents, orderLedger);
    }
}
