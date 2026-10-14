package fit.iuh.se.iamservice.controller;

import fit.iuh.se.iamservice.enums.RoleType;
import fit.iuh.se.iamservice.enums.UserStatus;
import fit.iuh.se.iamservice.repository.UserRepository;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Danh sách doanh nghiệp nhận thông báo chung (vd. đổi bảng giá) — chỉ khoá nội bộ.
 *
 * Nằm dưới /v1/auth (đã permitAll) giống {@code /v1/auth/simulator-token}: iam không
 * có bộ lọc khoá nội bộ, nên kiểm khoá ngay tại đây; sai/thiếu khoá thì trả 404 như
 * thể endpoint không tồn tại.
 */
@RestController
@RequestMapping("/v1/auth/internal")
public class NotificationRecipientController {

    private final UserRepository userRepository;
    private final String internalApiKey;

    public NotificationRecipientController(
            UserRepository userRepository,
            @Value("${app.internal-api-key:}") String internalApiKey) {
        this.userRepository = userRepository;
        this.internalApiKey = internalApiKey;
    }

    /** (userId, enterpriseId) của mọi tài khoản doanh nghiệp không bị khoá, chưa xoá. */
    @GetMapping("/notification-recipients/businesses")
    public ResponseEntity<List<Map<String, Object>>> businesses(
            @RequestHeader(value = "X-Internal-Api-Key", required = false) String providedKey) {
        if (!isValidInternalKey(providedKey)) {
            return ResponseEntity.notFound().build();
        }
        List<Map<String, Object>> recipients = userRepository
                .findNotificationRecipients(RoleType.BUSINESS, UserStatus.ACTIVE).stream()
                .map(row -> {
                    Map<String, Object> item = new HashMap<>();
                    item.put("userId", row[0]);
                    item.put("enterpriseId", row[1]);
                    return item;
                })
                .toList();
        return ResponseEntity.ok(recipients);
    }

    private boolean isValidInternalKey(String provided) {
        if (internalApiKey.isEmpty() || provided == null) {
            return false;
        }
        return MessageDigest.isEqual(
                provided.getBytes(StandardCharsets.UTF_8),
                internalApiKey.getBytes(StandardCharsets.UTF_8));
    }
}
