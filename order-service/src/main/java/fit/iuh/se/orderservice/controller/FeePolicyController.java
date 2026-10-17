package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.dto.response.ApiResponse;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicy;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicyNoticeJob;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicyService;
import fit.iuh.se.orderservice.service.feepolicy.FeePolicyService.Schedule;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Ưu đãi & phí theo hạng. Đặt dưới /api/v1/tiers vì gateway đã chuyển tiền tố
 * này sang order-service. Đọc: mọi người đã đăng nhập. Sửa: chỉ SUPER_ADMIN,
 * và chỉ bằng cách hẹn ngày (không có API sửa thẳng chính sách đang áp dụng).
 */
@Tag(name = "Fee policy", description = "Ưu đãi & phí theo hạng có hẹn ngày áp dụng")
@RestController
@RequestMapping("/api/v1/tiers/fee-policy")
@RequiredArgsConstructor
public class FeePolicyController {
    private static final Set<String> ADMIN_ROLES = Set.of("ROLE_SUPER_ADMIN");

    private final FeePolicyService feePolicyService;
    private final FeePolicyNoticeJob noticeJob;

    @Operation(summary = "Ưu đãi & phí đang áp dụng và thay đổi sắp tới (DN, tài xế)")
    @GetMapping
    public ApiResponse<Map<String, Object>> publicView(Authentication authentication) {
        CallerIdentity.userId(authentication);
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("current", feePolicyService.current().policy().toJson());
        view.put("upcoming", feePolicyService.pending().map(schedule -> {
            Map<String, Object> upcoming = new LinkedHashMap<>();
            upcoming.put("effectiveAt", schedule.effectiveAt());
            upcoming.put("reason", schedule.reason());
            upcoming.put("after", schedule.policy().toJson());
            upcoming.put("changes", schedule.changes());
            upcoming.put("announcedAt", schedule.createdAt());
            return upcoming;
        }).orElse(null));
        view.put("noticeDays", feePolicyService.noticeDays());
        return ApiResponse.success(view);
    }

    @Operation(summary = "Trang admin: đang áp dụng, mặc định, lịch chờ, luật hẹn ngày")
    @GetMapping("/admin")
    public ApiResponse<Map<String, Object>> adminView(Authentication authentication) {
        CallerIdentity.requireAnyRole(authentication, ADMIN_ROLES);
        return ApiResponse.success(adminState());
    }

    @Operation(summary = "Lịch sử thao tác và các lịch gần đây")
    @GetMapping("/admin/history")
    public ApiResponse<Map<String, Object>> history(Authentication authentication,
                                                    @RequestParam(defaultValue = "50") int limit) {
        CallerIdentity.requireAnyRole(authentication, ADMIN_ROLES);
        int safe = Math.max(1, Math.min(limit, 200));
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("events", feePolicyService.history(safe));
        view.put("schedules", feePolicyService.recent(safe).stream().map(FeePolicyController::scheduleView).toList());
        return ApiResponse.success(view);
    }

    @Operation(summary = "Hẹn đổi ưu đãi & phí (reset=true: về mặc định)")
    @PostMapping("/admin/schedules")
    public ApiResponse<Map<String, Object>> schedule(Authentication authentication, HttpServletRequest request,
                                                     @RequestBody Map<String, Object> body) {
        CallerIdentity.requireAnyRole(authentication, ADMIN_ROLES);
        boolean reset = Boolean.TRUE.equals(body.get("reset"));
        FeePolicy policy = reset ? null : parsePolicy(body.get("policy"));
        Schedule schedule = feePolicyService.schedule(policy, parseInstant(body.get("effectiveAt")),
                asText(body.get("reason")), CallerIdentity.userId(authentication), displayName(request),
                expectedVersion(body));
        noticeJob.trigger();
        return ApiResponse.success(Map.of("schedule", scheduleView(schedule), "state", adminState()));
    }

    @Operation(summary = "Huỷ lịch đang chờ")
    @PostMapping("/admin/schedules/{id}/cancel")
    public ApiResponse<Map<String, Object>> cancel(Authentication authentication, HttpServletRequest request,
                                                   @PathVariable UUID id, @RequestBody Map<String, Object> body) {
        CallerIdentity.requireAnyRole(authentication, ADMIN_ROLES);
        Schedule schedule = feePolicyService.cancel(id, asText(body.get("reason")), CallerIdentity.userId(authentication),
                displayName(request), expectedVersion(body));
        noticeJob.trigger();
        return ApiResponse.success(Map.of("schedule", scheduleView(schedule), "state", adminState()));
    }

    private Map<String, Object> adminState() {
        FeePolicyService.Effective current = feePolicyService.current();
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("effective", current.policy().toJson());
        view.put("effectiveScheduleId", current.scheduleId());
        view.put("defaults", feePolicyService.defaults().toJson());
        view.put("warnings", FeePolicyService.warnings(current.policy()));
        view.put("pending", feePolicyService.pending().map(FeePolicyController::scheduleView).orElse(null));
        view.put("version", feePolicyService.version());
        view.put("noticeDays", feePolicyService.noticeDays());
        view.put("reminderDays", feePolicyService.reminderDays());
        view.put("minimumEffectiveAt", feePolicyService.minimumEffectiveAt());
        return view;
    }

    static Map<String, Object> scheduleView(Schedule schedule) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("id", schedule.id());
        view.put("action", schedule.action());
        view.put("status", schedule.status());
        view.put("effectiveAt", schedule.effectiveAt());
        view.put("reason", schedule.reason());
        view.put("policy", schedule.policy().toJson());
        view.put("before", schedule.before().toJson());
        view.put("changes", schedule.changes());
        view.put("warnings", FeePolicyService.warnings(schedule.policy()));
        view.put("createdByName", schedule.createdByName());
        view.put("createdAt", schedule.createdAt());
        view.put("replaces", schedule.replaces());
        view.put("replacedBy", schedule.replacedBy());
        view.put("canceledAt", schedule.canceledAt());
        view.put("canceledByName", schedule.canceledByName());
        view.put("cancelReason", schedule.cancelReason());
        view.put("appliedAt", schedule.appliedAt());
        view.put("notices", schedule.notices());
        return view;
    }

    @SuppressWarnings("unchecked")
    private static FeePolicy parsePolicy(Object raw) {
        if (!(raw instanceof Map<?, ?> map)) {
            throw new BadRequestException("Thiếu chính sách phí (policy).");
        }
        try {
            return FeePolicy.fromJson((Map<String, Object>) map);
        } catch (IllegalArgumentException error) {
            throw new BadRequestException(error.getMessage());
        }
    }

    private static OffsetDateTime parseInstant(Object raw) {
        if (!(raw instanceof String text) || text.isBlank()) {
            throw new BadRequestException("Thiếu ngày áp dụng (ISO-8601 có múi giờ, vd. 2026-11-15T00:00:00+07:00).");
        }
        try {
            return OffsetDateTime.parse(text.trim());
        } catch (DateTimeParseException error) {
            throw new BadRequestException("Ngày áp dụng phải là ISO-8601 có múi giờ, vd. 2026-11-15T00:00:00+07:00.");
        }
    }

    private static int expectedVersion(Map<String, Object> body) {
        Object raw = body.get("expectedVersion");
        if (!(raw instanceof Integer version) || version < 0) {
            throw new BadRequestException("Thiếu expectedVersion (phiên bản lúc mở trang).");
        }
        return version;
    }

    private static String asText(Object raw) {
        return raw == null ? null : raw.toString();
    }

    private static String displayName(HttpServletRequest request) {
        Object name = request.getAttribute(fit.iuh.se.orderservice.security.JwtAuthenticationFilter.DISPLAY_NAME_ATTRIBUTE);
        return name instanceof String text && !text.isBlank() ? text : null;
    }
}
