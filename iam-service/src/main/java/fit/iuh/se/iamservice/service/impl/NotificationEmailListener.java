package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.config.RabbitMQConfig;
import fit.iuh.se.iamservice.enums.UserStatus;
import fit.iuh.se.iamservice.model.NotificationEmailLog;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.repository.NotificationEmailLogRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.service.SmtpEmailService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.*;
import java.util.stream.Collectors;

/**
 * Gửi email cho lô thông báo có {@code email: true} (vd. đổi bảng giá).
 *
 * notification-service lo chuông + push; iam giữ địa chỉ email nên email gửi từ
 * đây. Cùng event {@code notification.broadcast}, hàng đợi riêng của iam nên lỗi
 * SMTP không làm chậm hay mất thông báo trong app.
 */
@Slf4j
@Component
public class NotificationEmailListener {

    private static final ZoneId VIETNAM = ZoneId.of("Asia/Ho_Chi_Minh");

    private final UserRepository userRepository;
    private final NotificationEmailLogRepository emailLogRepository;
    private final SmtpEmailService smtpEmailService;
    private final int dailyLimit;

    public NotificationEmailListener(
            UserRepository userRepository,
            NotificationEmailLogRepository emailLogRepository,
            SmtpEmailService smtpEmailService,
            @Value("${app.mail.daily-limit:400}") int dailyLimit) {
        this.userRepository = userRepository;
        this.emailLogRepository = emailLogRepository;
        this.smtpEmailService = smtpEmailService;
        this.dailyLimit = dailyLimit;
    }

    @RabbitListener(queues = RabbitMQConfig.NOTIFICATION_EMAIL_QUEUE)
    public void handleBroadcast(Map<String, Object> payload) {
        if (!Boolean.TRUE.equals(payload.get("email"))) {
            return;
        }
        String broadcastId = asText(payload.get("broadcastId"));
        String title = asText(payload.get("title"));
        if (!StringUtils.hasText(broadcastId) || !StringUtils.hasText(title)) {
            log.warn("notification.broadcast thiếu broadcastId/title, bỏ qua email.");
            return;
        }
        List<UUID> userIds = parseUserIds(payload.get("userIds"));
        if (userIds.isEmpty()) {
            return;
        }
        Set<UUID> done = emailLogRepository.findByBroadcastIdAndUserIdIn(broadcastId, userIds).stream()
                .map(NotificationEmailLog::getUserId)
                .collect(Collectors.toSet());
        Map<UUID, User> users = userRepository.findAllById(userIds).stream()
                .collect(Collectors.toMap(User::getId, user -> user));
        String body = asText(payload.get("body"));
        String detail = asText(payload.get("detail"));
        boolean configured = smtpEmailService.isConfigured();
        Instant startOfDay = LocalDate.now(VIETNAM).atStartOfDay(VIETNAM).toInstant();
        long sentToday = emailLogRepository.countByStatusAndCreatedAtGreaterThanEqual(
                NotificationEmailLog.Status.SENT, startOfDay);

        int sent = 0;
        for (UUID userId : userIds) {
            if (done.contains(userId)) {
                continue;
            }
            User user = users.get(userId);
            String email = user == null ? null : user.getEmail();
            NotificationEmailLog.Status status;
            String error = null;
            if (user == null || user.getStatus() == UserStatus.LOCKED || !StringUtils.hasText(email)) {
                status = NotificationEmailLog.Status.SKIPPED_NO_EMAIL;
            } else if (!configured) {
                status = NotificationEmailLog.Status.SKIPPED_NOT_CONFIGURED;
            } else if (sentToday >= dailyLimit) {
                status = NotificationEmailLog.Status.SKIPPED_DAILY_LIMIT;
            } else {
                try {
                    smtpEmailService.sendNotification(email, title, body, detail);
                    status = NotificationEmailLog.Status.SENT;
                    sentToday++;
                    sent++;
                } catch (Exception failure) {
                    status = NotificationEmailLog.Status.FAILED;
                    error = truncate(failure.getMessage(), 500);
                }
            }
            emailLogRepository.save(NotificationEmailLog.builder()
                    .broadcastId(broadcastId)
                    .userId(userId)
                    .email(email)
                    .status(status)
                    .error(error)
                    .createdAt(Instant.now())
                    .build());
        }
        if (!configured) {
            log.warn("Lô {}: chưa cấu hình Gmail SMTP (MAIL_USERNAME/MAIL_APP_PASSWORD), không gửi email.", broadcastId);
        } else {
            log.info("Lô {}: đã gửi {} email.", broadcastId, sent);
        }
    }

    private static List<UUID> parseUserIds(Object raw) {
        if (!(raw instanceof Collection<?> values)) {
            return List.of();
        }
        LinkedHashSet<UUID> ids = new LinkedHashSet<>();
        for (Object value : values) {
            try {
                ids.add(UUID.fromString(String.valueOf(value)));
            } catch (IllegalArgumentException ignored) {
                // id lạ: bỏ qua người đó, không làm hỏng cả lô
            }
        }
        return new ArrayList<>(ids);
    }

    private static String asText(Object value) {
        return value == null ? null : String.valueOf(value);
    }

    private static String truncate(String value, int max) {
        if (value == null) {
            return null;
        }
        return value.length() <= max ? value : value.substring(0, max);
    }
}
