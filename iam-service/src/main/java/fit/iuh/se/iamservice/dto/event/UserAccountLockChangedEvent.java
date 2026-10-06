package fit.iuh.se.iamservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.List;
import java.util.UUID;

/**
 * Admin vừa khoá / mở khoá một tài khoản (trang /admin/users). Đăng nhập, refresh
 * và session đang mở đã bị chặn ngay trong iam-service; event này để các service
 * giữ trạng thái riêng tự chặn phần của mình - fleet-service nghe routing key
 * user.account.lock_changed để không cho tài xế bị khoá nhận chuyến mới.
 *
 * Khoá và mở khoá đi chung một routing key (cờ {@code locked}) để nằm chung một
 * queue, giữ đúng thứ tự khi admin khoá rồi mở lại liên tiếp.
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class UserAccountLockChangedEvent {
    private UUID userId;
    /** true = vừa bị khoá, false = vừa được mở khoá. */
    private boolean locked;
    /** Lý do khoá (hoặc ghi chú khi mở khoá, có thể null). */
    private String reason;
    /** Vai trò của tài khoản (DRIVER, BUSINESS, ...) để consumer lọc nhanh. */
    private List<String> roles;
    /** Admin thực hiện thao tác. */
    private UUID actorUserId;
}
