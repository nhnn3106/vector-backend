package fit.iuh.se.orderservice.service.claim;

import fit.iuh.se.orderservice.config.RabbitMQConfig;
import fit.iuh.se.orderservice.entities.claim.ParcelClaim;
import fit.iuh.se.orderservice.entities.claim.ParcelClaimUnit;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.outbox.OutboxWriter;
import fit.iuh.se.orderservice.repositories.ParcelClaimRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.*;

/**
 * Áp mức xử lý tài xế sau khi admin chốt hồ sơ (PLAN_BaoThieuKien.md mục 4.2, Q10).
 *
 * <ul>
 *   <li>Khoá (7/30 ngày hay vĩnh viễn) mà tài xế còn kiện đang nhận / chở: hồ sơ ở
 *       {@code PENDING}, fleet chặn nhận chuyến mới ({@code driver.dispatch-hold}),
 *       tài xế chạy nốt chuyến. Job quét thấy hết kiện thì mới gửi lệnh khoá sang iam.
 *       Khoá vĩnh viễn cũng chờ (user chốt 13/12): khoá ngay thì tài xế bị đá khỏi app,
 *       kiện trên xe kẹt vì luồng bàn giao do chính tài xế mở.</li>
 *   <li>Không còn kiện nào: gửi lệnh khoá ngay.</li>
 *   <li>Cảnh cáo / không xử lý: chỉ thông báo, không khoá.</li>
 * </ul>
 * Lệnh khoá đi qua outbox ({@code driver.sanction.apply}); iam khoá bằng đúng luồng
 * khoá của admin (đăng xuất mọi thiết bị, phát user.account.lock_changed cho fleet).
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class ClaimSanctionService {

    public static final String SANCTION_APPLY_ROUTING_KEY = "driver.sanction.apply";
    public static final String DISPATCH_HOLD_ROUTING_KEY = "driver.dispatch-hold";
    static final String PENDING = "PENDING";
    static final String APPLIED = "APPLIED";
    static final String NONE = "NONE";

    /** Kiện còn "trên tay" tài xế: chưa xong thì chưa khoá. */
    static final Set<ShipmentUnitStatus> ACTIVE = EnumSet.of(ShipmentUnitStatus.ASSIGNED, ShipmentUnitStatus.PICKING_UP,
            ShipmentUnitStatus.PICKED_UP, ShipmentUnitStatus.IN_TRANSIT, ShipmentUnitStatus.DELAYED,
            ShipmentUnitStatus.RETURNING);

    private final ParcelClaimRepository claimRepository;
    private final ShipmentUnitRepository shipmentUnitRepository;
    private final OutboxWriter outbox;
    private final ClaimNotifier notifier;

    /** Gọi trong transaction của {@code decide}. */
    public void onDecided(ParcelClaim claim) {
        Integer days = lockDays(claim.getDriverSanction());
        boolean ban = "BAN".equals(claim.getDriverSanction());
        if (days == null && !ban) {
            claim.setSanctionStatus(NONE);
            return;
        }
        if (hasActiveUnits(claim)) {
            claim.setSanctionStatus(PENDING);
            driverIds(claim).forEach(driverId -> enqueueHold(driverId, claim));
            notifier.send(claim, ClaimNotifier.sanctionPending(claim));
            log.info("[CLAIM] {}: tài xế còn kiện đang chở, hoãn {} tới khi xong chuyến.",
                    claim.getClaimCode(), claim.getDriverSanction());
            return;
        }
        apply(claim);
    }

    /** Job: hồ sơ đang hoãn khoá mà tài xế đã xong hết kiện thì khoá. */
    @Transactional
    public int applyDue() {
        int applied = 0;
        for (ParcelClaim claim : claimRepository.findBySanctionStatus(PENDING)) {
            if (!hasActiveUnits(claim) && apply(claim)) {
                claimRepository.save(claim);
                applied++;
            }
        }
        return applied;
    }

    /** @return true nếu đã gửi lệnh khoá cho mọi tài xế của hồ sơ. */
    boolean apply(ParcelClaim claim) {
        List<UUID> drivers = driverIds(claim);
        Map<UUID, UUID> users = new LinkedHashMap<>();
        for (UUID driverId : drivers) {
            UUID userId = notifier.iamUserIdOf(driverId);
            if (userId == null) {
                // fleet lỗi: giữ PENDING, lượt quét sau thử lại.
                claim.setSanctionStatus(PENDING);
                return false;
            }
            users.put(driverId, userId);
        }
        Integer days = lockDays(claim.getDriverSanction());
        users.values().forEach(userId -> {
            Map<String, Object> event = new LinkedHashMap<>();
            event.put("userId", userId.toString());
            event.put("durationDays", days);
            event.put("reason", "Hồ sơ khiếu nại " + claim.getClaimCode() + ": " + claim.getDecisionNote());
            event.put("adminId", claim.getDecidedBy() != null ? claim.getDecidedBy().toString() : null);
            event.put("claimCode", claim.getClaimCode());
            outbox.enqueue("DriverSanction:" + userId, "DriverSanctionApply", RabbitMQConfig.EXCHANGE_NAME,
                    SANCTION_APPLY_ROUTING_KEY, event);
        });
        claim.setSanctionStatus(APPLIED);
        claim.setSanctionAppliedAt(LocalDateTime.now());
        log.info("[CLAIM] {}: đã gửi lệnh {} cho {} tài xế.", claim.getClaimCode(), claim.getDriverSanction(), users.size());
        return true;
    }

    private void enqueueHold(UUID fleetDriverId, ParcelClaim claim) {
        Map<String, Object> event = new LinkedHashMap<>();
        event.put("driverId", fleetDriverId.toString());
        event.put("hold", true);
        event.put("reason", "Chờ khoá theo hồ sơ " + claim.getClaimCode());
        outbox.enqueue("DriverSanction:" + fleetDriverId, "DriverDispatchHold", RabbitMQConfig.EXCHANGE_NAME,
                DISPATCH_HOLD_ROUTING_KEY, event);
    }

    private boolean hasActiveUnits(ParcelClaim claim) {
        return driverIds(claim).stream()
                .anyMatch(driverId -> shipmentUnitRepository.countByDriverIdAndStatusIn(driverId, ACTIVE) > 0);
    }

    private static List<UUID> driverIds(ParcelClaim claim) {
        return claim.getUnits().stream().map(ParcelClaimUnit::getDriverId).filter(Objects::nonNull).distinct().toList();
    }

    static Integer lockDays(String sanction) {
        if ("SUSPEND_7D".equals(sanction)) return 7;
        if ("SUSPEND_30D".equals(sanction)) return 30;
        return null;
    }
}
