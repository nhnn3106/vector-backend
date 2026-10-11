package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.PlatformRevenueEntry;
import fit.iuh.se.paymentservice.entity.PlatformRevenueKind;
import fit.iuh.se.paymentservice.entity.WithdrawalRequest;
import fit.iuh.se.paymentservice.repository.PlatformRevenueEntryRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.ZoneId;

/**
 * Ghi sổ doanh thu nền tảng ({@link PlatformRevenueEntry}). Chạy chung
 * transaction với bút toán ví tương ứng nên sổ không lệch với ví; mỗi khoản có
 * {@code sourceKey} riêng để event gửi lại hay ghi bù nhiều lần không cộng hai lần.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class PlatformRevenueLedger {

    private final PlatformRevenueEntryRepository repository;

    /** Thông tin đơn đi kèm một lần chia cước — lấy từ event order.delivered / order.returned. */
    public record TripContext(String orderId, String orderCode, String driverUserId, String businessUserId,
                              String paymentMethod, String serviceType) {
    }

    public static String tripKey(PlatformRevenueKind kind, String orderId, String driverUserId) {
        return (kind == PlatformRevenueKind.RETURN_TRIP_FEE ? "RETURN:" : "TRIP:") + orderId + ":" + driverUserId;
    }

    public void recordTrip(PlatformRevenueKind kind, TripContext context,
                           CashflowAllocationService.TripFareSplit split, Instant occurredAt) {
        if (split == null || context == null || context.orderId() == null) {
            return;
        }
        save(PlatformRevenueEntry.builder()
                .kind(kind)
                .sourceKey(tripKey(kind, context.orderId(), context.driverUserId()))
                .orderId(context.orderId())
                .orderCode(context.orderCode())
                .driverUserId(context.driverUserId())
                .businessUserId(context.businessUserId())
                .paymentMethod(upper(context.paymentMethod()))
                .serviceType(upper(context.serviceType()))
                .grossFare(split.grossFare())
                .paidFare(split.paidFare())
                .feeRate(split.feeRate())
                .driverShare(split.driverShare())
                .promotionSubsidy(split.promotionSubsidy())
                .platformAmount(split.platformAmount())
                .occurredAt(occurredAt != null ? occurredAt : Instant.now())
                .build());
    }

    /** Phí rút tiền chỉ thành doanh thu khi lệnh được duyệt (từ chối thì hoàn đủ cho người rút). */
    public boolean recordWithdrawalFee(WithdrawalRequest request) {
        if (request == null || request.getFeeAmount() == null || request.getFeeAmount().signum() <= 0) {
            return false;
        }
        return save(PlatformRevenueEntry.builder()
                .kind(PlatformRevenueKind.WITHDRAWAL_FEE)
                .sourceKey("WITHDRAWAL:" + request.getId())
                .payerUserId(request.getUserId())
                .referenceCode(request.getRequestCode())
                .platformAmount(request.getFeeAmount())
                .occurredAt(toInstant(request.getProcessedAt()))
                .build());
    }

    /** Ghi bù: trả về true nếu dòng mới được thêm. */
    public boolean saveIfAbsent(PlatformRevenueEntry entry) {
        return save(entry);
    }

    private boolean save(PlatformRevenueEntry entry) {
        if (repository.existsBySourceKey(entry.getSourceKey())) {
            log.debug("Sổ doanh thu đã có {}, bỏ qua.", entry.getSourceKey());
            return false;
        }
        if (entry.getPlatformAmount() == null) {
            entry.setPlatformAmount(BigDecimal.ZERO);
        }
        repository.save(entry);
        return true;
    }

    /** Cột LocalDateTime của payment-service lưu theo múi giờ JVM. */
    static Instant toInstant(java.time.LocalDateTime value) {
        return value != null ? value.atZone(ZoneId.systemDefault()).toInstant() : Instant.now();
    }

    private static String upper(String value) {
        return value != null && !value.isBlank() ? value.trim().toUpperCase() : null;
    }
}
