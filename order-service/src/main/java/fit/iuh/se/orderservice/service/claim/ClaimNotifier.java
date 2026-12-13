package fit.iuh.se.orderservice.service.claim;

import fit.iuh.se.orderservice.client.FleetGateway;
import fit.iuh.se.orderservice.config.RabbitMQConfig;
import fit.iuh.se.orderservice.entities.claim.ParcelClaim;
import fit.iuh.se.orderservice.entities.claim.ParcelClaimUnit;
import fit.iuh.se.orderservice.outbox.OutboxWriter;
import fit.iuh.se.orderservice.service.PricingChangeNotificationService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.text.NumberFormat;
import java.util.*;

/**
 * Thông báo hồ sơ thiếu kiện (PLAN_BaoThieuKien.md mục 7) cho doanh nghiệp và tài
 * xế: chuông + push qua {@code notification.broadcast} của notification-service.
 * Ghi vào outbox cùng transaction với thay đổi hồ sơ, nên hồ sơ không đổi thì không
 * ai nhận thông báo. broadcastId gắn mã bước nên event giao lại không nhân đôi.
 *
 * Tài xế: hồ sơ giữ id fleet, notification-service cần id IAM, tra qua fleet. Tra
 * lỗi thì bỏ qua thông báo tài xế (hồ sơ vẫn đi tiếp, tài xế xem trong app).
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class ClaimNotifier {

    static final String TYPE = "PARCEL_CLAIM";

    private final OutboxWriter outbox;
    private final FleetGateway fleetGateway;

    /** Một bước của hồ sơ: ai nhận gì. Chuỗi rỗng / null = người đó không nhận. */
    public record Notice(String step, String businessTitle, String businessBody,
                         String driverTitle, String driverBody) {}

    public void send(ParcelClaim claim, Notice notice) {
        if (claim == null || claim.getId() == null || notice == null) {
            return;
        }
        String broadcastBase = "claim:" + claim.getId() + ":" + notice.step();
        if (claim.getBusinessUserId() != null && hasText(notice.businessTitle())) {
            Map<String, Object> data = baseData(claim);
            data.put("href", "/dashboard/claims?id=" + claim.getId());
            enqueue(broadcastBase + ":business", List.of(claim.getBusinessUserId()),
                    notice.businessTitle(), notice.businessBody(), data);
        }
        if (hasText(notice.driverTitle())) {
            List<UUID> driverUsers = driverUserIds(claim);
            if (!driverUsers.isEmpty()) {
                Map<String, Object> data = baseData(claim);
                data.put("screen", "ClaimDetail");
                enqueue(broadcastBase + ":driver", driverUsers, notice.driverTitle(), notice.driverBody(), data);
            }
        }
    }

    // ------------------------------------------------------------ nội dung từng bước

    static Notice opened(ParcelClaim claim) {
        int count = claim.getUnits().size();
        return switch (claim.getSource()) {
            case DRIVER_DECLARED -> new Notice("opened",
                    "Đơn " + claim.getOrderCode() + " giao thiếu " + count + " kiện",
                    "Tài xế báo không tìm thấy " + count + " kiện khi giao. Hồ sơ " + claim.getClaimCode()
                            + " đã mở, nền tảng sẽ xét và báo kết quả.",
                    "Đã mở hồ sơ " + claim.getClaimCode(),
                    "Bạn báo giao thiếu " + count + " kiện đơn " + claim.getOrderCode()
                            + ". Ký quỹ của kiện thiếu được giữ tới khi có kết quả. Bạn có thể gửi giải trình trong mục Khiếu nại.");
            case RECIPIENT -> new Notice("recipient",
                    "Người nhận báo thiếu kiện đơn " + claim.getOrderCode(),
                    "Người nhận báo không nhận đủ hàng. Xác nhận trong 24 giờ để mở hồ sơ khiếu nại, quá hạn hệ thống tự bỏ qua.",
                    null, null);
            case PICKUP_DISPUTE -> new Notice("opened",
                    "Đã nhận hồ sơ " + claim.getClaimCode(),
                    "Nền tảng đã nhận phản đối lấy hàng thiếu của đơn " + claim.getOrderCode() + " và sẽ đối chiếu ảnh lấy hàng.",
                    "Bạn bị khiếu nại đơn " + claim.getOrderCode(),
                    "Doanh nghiệp cho rằng bạn đã nhận đủ " + count + " kiện khai thiếu lúc lấy hàng (hồ sơ "
                            + claim.getClaimCode() + "). Gửi giải trình trong mục Khiếu nại.");
            case BUSINESS -> new Notice("opened",
                    "Đã nhận hồ sơ " + claim.getClaimCode(),
                    "Nền tảng đã nhận báo thiếu " + count + " kiện của đơn " + claim.getOrderCode() + " và sẽ báo kết quả.",
                    "Bạn bị khiếu nại đơn " + claim.getOrderCode(),
                    "Doanh nghiệp báo thiếu " + count + " kiện sau khi giao (hồ sơ " + claim.getClaimCode()
                            + "). Gửi giải trình trong mục Khiếu nại.");
        };
    }

    static Notice needInfo(ParcelClaim claim, String note) {
        String body = "Hồ sơ " + claim.getClaimCode() + " cần bổ sung trong 72 giờ: " + note;
        return new Notice("need-info:" + System.currentTimeMillis(),
                "Hồ sơ " + claim.getClaimCode() + " cần bổ sung", body,
                "Hồ sơ " + claim.getClaimCode() + " cần bổ sung", body);
    }

    static Notice decided(ParcelClaim claim) {
        String code = claim.getClaimCode();
        return switch (claim.getStatus()) {
            case APPROVED -> new Notice("decided",
                    "Hồ sơ " + code + " được duyệt",
                    "Nền tảng đền " + money(claim.getApprovedAmount()) + " và hoàn cước " + money(claim.getFareRefundAmount())
                            + " vào ví của bạn.",
                    "Kết quả hồ sơ " + code + ": lỗi tài xế",
                    "Ví bị trừ " + money(claim.getApprovedAmount()) + " tiền hàng và " + money(claim.getFareRefundAmount())
                            + " cước kiện thiếu." + sanctionText(claim.getDriverSanction()) + " Lý do: " + claim.getDecisionNote());
            case APPROVED_PLATFORM -> new Notice("decided",
                    "Hồ sơ " + code + " được duyệt",
                    "Nền tảng đền " + money(claim.getApprovedAmount()) + " và hoàn cước " + money(claim.getFareRefundAmount())
                            + " vào ví của bạn.",
                    "Kết quả hồ sơ " + code,
                    "Nền tảng chịu thiệt hại, bạn không bị trừ tiền hay xử lý.");
            case REJECTED -> new Notice("decided",
                    "Hồ sơ " + code + " bị bác",
                    "Lý do: " + claim.getDecisionNote(),
                    "Hồ sơ " + code + " đã đóng",
                    "Khiếu nại không được chấp nhận, bạn không bị trừ tiền. Ký quỹ còn giữ (nếu có) đã trả lại.");
            default -> null;
        };
    }

    static Notice autoClosed(ParcelClaim claim) {
        return switch (claim.getStatus()) {
            case DISMISSED -> new Notice("auto-closed",
                    "Đã bỏ qua báo thiếu của người nhận",
                    "Quá 24 giờ không xác nhận nên báo thiếu kiện của người nhận (đơn " + claim.getOrderCode() + ") đã tự đóng.",
                    null, null);
            case REJECTED -> new Notice("auto-closed",
                    "Hồ sơ " + claim.getClaimCode() + " tự đóng",
                    "Quá 72 giờ không bổ sung thông tin nên hồ sơ bị bác.",
                    "Hồ sơ " + claim.getClaimCode() + " đã đóng",
                    "Hồ sơ quá hạn bổ sung nên bị bác, bạn không bị trừ tiền.");
            default -> null;
        };
    }

    static Notice sanctionPending(ParcelClaim claim) {
        return new Notice("sanction-pending", null, null,
                "Tài khoản sẽ bị khoá sau chuyến này",
                "Theo hồ sơ " + claim.getClaimCode() + ", tài khoản bị " + sanctionLabel(claim.getDriverSanction())
                        + " khi bạn xong các kiện đang chở. Bạn không nhận thêm chuyến mới.");
    }

    // ------------------------------------------------------------ nội bộ

    private void enqueue(String broadcastId, List<UUID> userIds, String title, String body, Map<String, Object> data) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("broadcastId", broadcastId);
        payload.put("userIds", userIds.stream().map(UUID::toString).toList());
        payload.put("title", title);
        payload.put("body", body);
        payload.put("type", TYPE);
        payload.put("data", data);
        outbox.enqueue(null, "NotificationBroadcast", RabbitMQConfig.EXCHANGE_NAME,
                PricingChangeNotificationService.NOTIFICATION_BROADCAST_ROUTING_KEY, payload);
    }

    private List<UUID> driverUserIds(ParcelClaim claim) {
        Set<UUID> fleetIds = new LinkedHashSet<>();
        claim.getUnits().stream().map(ParcelClaimUnit::getDriverId).filter(Objects::nonNull).forEach(fleetIds::add);
        List<UUID> users = new ArrayList<>();
        for (UUID fleetId : fleetIds) {
            UUID userId = iamUserIdOf(fleetId);
            if (userId != null) {
                users.add(userId);
            }
        }
        return users;
    }

    /** Id IAM của tài xế theo id fleet; lỗi thì null. */
    UUID iamUserIdOf(UUID fleetDriverId) {
        try {
            ResponseEntity<Map> response = fleetGateway.driverById(fleetDriverId);
            Object userId = response != null && response.getBody() != null ? response.getBody().get("userId") : null;
            return userId == null ? null : UUID.fromString(userId.toString());
        } catch (Exception e) {
            log.warn("[CLAIM] Không tra được id IAM của tài xế {}: {}", fleetDriverId, e.getMessage());
            return null;
        }
    }

    private static Map<String, Object> baseData(ParcelClaim claim) {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("kind", TYPE);
        data.put("claimId", claim.getId().toString());
        data.put("claimCode", claim.getClaimCode());
        data.put("orderCode", claim.getOrderCode());
        return data;
    }

    static String sanctionLabel(String sanction) {
        if (sanction == null) return "";
        return switch (sanction) {
            case "WARNING" -> "cảnh cáo";
            case "SUSPEND_7D" -> "khoá 7 ngày";
            case "SUSPEND_30D" -> "khoá 30 ngày";
            case "BAN" -> "khoá vĩnh viễn";
            default -> "";
        };
    }

    private static String sanctionText(String sanction) {
        String label = sanctionLabel(sanction);
        return label.isEmpty() ? "" : " Hình thức xử lý: " + label + ".";
    }

    private static String money(BigDecimal value) {
        NumberFormat format = NumberFormat.getIntegerInstance(Locale.forLanguageTag("vi-VN"));
        return format.format(value == null ? BigDecimal.ZERO : value) + "đ";
    }

    private static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }
}
