package fit.iuh.se.orderservice.service.feepolicy;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import fit.iuh.se.orderservice.config.TierProperties;
import fit.iuh.se.orderservice.enums.MembershipTier;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.exception.ResourceNotFoundException;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Ưu đãi & phí theo hạng có hẹn ngày áp dụng — cùng luật với bảng giá cước
 * (ai-routing-service): đổi phải hẹn từ 00:00 (giờ VN) hôm nay + {@code noticeDays}
 * ngày trở đi, mỗi lúc một lịch chờ, hẹn mới thì lịch cũ bị huỷ.
 *
 * <p>Chính sách đang hiệu lực tại thời điểm t = lịch (đang chờ hoặc đã áp dụng)
 * có ngày áp dụng gần nhất ≤ t; không có thì là mặc định. Đọc thuần từ bảng nên
 * tới giờ là đổi ngay; job chỉ ghi trạng thái APPLIED và gửi thông báo.
 *
 * <p>Đơn lưu {@code fee_policy_id} lúc tạo: phí nền tảng và phí hoàn của đơn tính
 * theo chính sách ngày đặt, kể cả khi giao/hoàn sau ngày đổi.
 */
@Slf4j
@Service
public class FeePolicyService {

    public static final String STATUS_SCHEDULED = "SCHEDULED";
    public static final String STATUS_APPLIED = "APPLIED";
    public static final String STATUS_CANCELED = "CANCELED";
    public static final String STAGE_SCHEDULED = "SCHEDULED";
    public static final String STAGE_REMINDER = "REMINDER";
    public static final String STAGE_APPLIED = "APPLIED";
    public static final String STAGE_CANCELED = "CANCELED";

    static final BigDecimal MAX_TIER_RATE = new BigDecimal("0.30");
    static final BigDecimal MAX_RETURN_FEE_RATE = BigDecimal.ONE;
    private static final ZoneId VIETNAM = ZoneId.of("Asia/Ho_Chi_Minh");
    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("dd/MM/yyyy");

    public record Schedule(
            UUID id, String action, FeePolicy policy, FeePolicy before, OffsetDateTime effectiveAt, String status,
            String reason, UUID createdBy, String createdByName, OffsetDateTime createdAt, UUID replaces, UUID replacedBy,
            OffsetDateTime canceledAt, String canceledByName, String cancelReason, OffsetDateTime appliedAt,
            Map<String, OffsetDateTime> notices) {

        public List<FeePolicy.Change> changes() {
            return before.diff(policy);
        }
    }

    /** Chính sách đang hiệu lực và lịch sinh ra nó (null = mặc định). */
    public record Effective(UUID scheduleId, FeePolicy policy) {}

    public record NoticeTask(Schedule schedule, String stage) {}

    private final JdbcTemplate jdbc;
    private final TierProperties tierProperties;
    private final BigDecimal defaultReturnFeeRate;
    private final int noticeDays;
    private final int reminderDays;
    private final ObjectMapper json = new ObjectMapper();
    private final Map<UUID, FeePolicy> policyCache = new ConcurrentHashMap<>();
    private Clock clock = Clock.systemUTC();
    /**
     * Chính sách hiện hành đọc ở mỗi lần báo giá/tạo đơn: giữ tối đa {@link #CURRENT_TTL}
     * và không bao giờ quá ngày áp dụng của lịch kế tiếp, nên tới giờ vẫn đổi đúng lúc.
     */
    static final Duration CURRENT_TTL = Duration.ofSeconds(30);
    private record CachedCurrent(Effective effective, OffsetDateTime validUntil) {}
    private volatile CachedCurrent currentCache;

    public FeePolicyService(
            JdbcTemplate jdbc,
            TierProperties tierProperties,
            @Value("${app.return-fee-rate:0.5}") BigDecimal defaultReturnFeeRate,
            @Value("${fee-policy.notice-days:30}") int noticeDays,
            @Value("${fee-policy.reminder-days:7}") int reminderDays) {
        this.jdbc = jdbc;
        this.tierProperties = tierProperties;
        this.defaultReturnFeeRate = defaultReturnFeeRate;
        this.noticeDays = noticeDays;
        this.reminderDays = reminderDays;
    }

    void setClock(Clock clock) {
        this.clock = clock;
    }

    public int noticeDays() {
        return noticeDays;
    }

    public int reminderDays() {
        return reminderDays;
    }

    // ------------------------------------------------------------------ đọc

    /** Mức trong biến môi trường (tier.* + app.return-fee-rate). */
    public FeePolicy defaults() {
        Map<MembershipTier, BigDecimal> discounts = new EnumMap<>(MembershipTier.class);
        tierProperties.getEnterprise().getLevels().forEach(level -> discounts.put(level.getTier(), level.getDiscountRate()));
        Map<MembershipTier, BigDecimal> fees = new EnumMap<>(MembershipTier.class);
        tierProperties.getDriver().getLevels().forEach(level -> fees.put(level.getTier(), level.getPlatformFeeRate()));
        for (MembershipTier tier : MembershipTier.values()) {
            discounts.putIfAbsent(tier, BigDecimal.ZERO);
            fees.putIfAbsent(tier, tierProperties.getDriver().getDefaultPlatformFeeRate());
        }
        return new FeePolicy(discounts, fees, defaultReturnFeeRate == null ? BigDecimal.ZERO : defaultReturnFeeRate);
    }

    public Effective current() {
        OffsetDateTime now = now();
        CachedCurrent cached = currentCache;
        if (cached != null && now.isBefore(cached.validUntil())) {
            return cached.effective();
        }
        Effective effective = effectiveAt(now);
        OffsetDateTime validUntil = now.plus(CURRENT_TTL);
        List<OffsetDateTime> next = jdbc.query("""
                SELECT effective_at FROM fee_policy_schedules
                WHERE status IN ('SCHEDULED', 'APPLIED') AND effective_at > ?
                ORDER BY effective_at LIMIT 1
                """, (rs, i) -> rs.getObject("effective_at", OffsetDateTime.class), now);
        if (!next.isEmpty() && next.get(0) != null && next.get(0).isBefore(validUntil)) {
            validUntil = next.get(0);
        }
        currentCache = new CachedCurrent(effective, validUntil);
        return effective;
    }

    /** Bỏ cache chính sách hiện hành (sau khi hẹn/huỷ lịch). */
    void evictCurrent() {
        currentCache = null;
    }

    public FeePolicy policyAt(OffsetDateTime at) {
        return effectiveAt(at == null ? now() : at).policy();
    }

    public Effective effectiveAt(OffsetDateTime at) {
        List<Effective> rows = jdbc.query("""
                SELECT id, policy::text AS policy FROM fee_policy_schedules
                WHERE status IN ('SCHEDULED', 'APPLIED') AND effective_at <= ?
                ORDER BY effective_at DESC, created_at DESC LIMIT 1
                """, (rs, i) -> {
            UUID id = rs.getObject("id", UUID.class);
            return new Effective(id, policyCache.computeIfAbsent(id, ignored -> parse(rs, "policy")));
        }, at);
        return rows.isEmpty() ? new Effective(null, defaults()) : rows.get(0);
    }

    /** Chính sách của một đơn (lưu lúc tạo đơn); null = mặc định. */
    public FeePolicy policyFor(UUID scheduleId) {
        if (scheduleId == null) {
            return defaults();
        }
        FeePolicy cached = policyCache.get(scheduleId);
        if (cached != null) {
            return cached;
        }
        List<FeePolicy> rows = jdbc.query("SELECT policy::text AS policy FROM fee_policy_schedules WHERE id = ?",
                (rs, i) -> parse(rs, "policy"), scheduleId);
        if (rows.isEmpty()) {
            log.warn("[FEE-POLICY] Không thấy chính sách {} của đơn, dùng mặc định.", scheduleId);
            return defaults();
        }
        policyCache.put(scheduleId, rows.get(0));
        return rows.get(0);
    }

    public Optional<Schedule> pending() {
        return jdbc.query(SELECT_SCHEDULE + " WHERE status = 'SCHEDULED' AND effective_at > ? LIMIT 1",
                this::mapSchedule, now()).stream().findFirst();
    }

    public List<Schedule> recent(int limit) {
        return jdbc.query(SELECT_SCHEDULE + " ORDER BY created_at DESC LIMIT ?", this::mapSchedule, limit);
    }

    public int version() {
        Integer count = jdbc.queryForObject("SELECT count(*) FROM fee_policy_history", Integer.class);
        return count == null ? 0 : count;
    }

    public List<Map<String, Object>> history(int limit) {
        return jdbc.queryForList("""
                SELECT h.id, h.action, h.schedule_id AS "scheduleId", h.actor_name AS "actorName", h.reason,
                       h.created_at AS "createdAt", s.effective_at AS "effectiveAt"
                FROM fee_policy_history h JOIN fee_policy_schedules s ON s.id = h.schedule_id
                ORDER BY h.id DESC LIMIT ?
                """, limit);
    }

    /** Ngày áp dụng sớm nhất: 00:00 (giờ VN) hôm nay + noticeDays ngày. */
    public OffsetDateTime minimumEffectiveAt() {
        return now().atZoneSameInstant(VIETNAM).toLocalDate().plusDays(noticeDays)
                .atStartOfDay(VIETNAM).toOffsetDateTime();
    }

    // ------------------------------------------------------------------ ghi

    /**
     * Hẹn đổi sang {@code policy} (null = về mặc định) từ {@code effectiveAt}.
     * Lịch đang chờ (nếu có) bị huỷ và thay bằng lịch này.
     */
    @Transactional
    public Schedule schedule(FeePolicy policy, OffsetDateTime effectiveAt, String reason,
                             UUID actorId, String actorName, int expectedVersion) {
        lock();
        checkVersion(expectedVersion);
        applyDueLocked();
        String cleanReason = requireReason(reason);
        if (effectiveAt == null) {
            throw new BadRequestException("Thiếu ngày áp dụng.");
        }
        OffsetDateTime minimum = minimumEffectiveAt();
        if (effectiveAt.isBefore(minimum) || !effectiveAt.isAfter(now())) {
            throw new BadRequestException("Ngày áp dụng sớm nhất là "
                    + (minimum.isAfter(now()) ? minimum : now()).atZoneSameInstant(VIETNAM).format(DAY)
                    + " (báo trước " + noticeDays + " ngày).");
        }
        FeePolicy after = policy == null ? defaults() : policy;
        validate(after);
        FeePolicy before = current().policy();
        if (before.diff(after).isEmpty()) {
            throw new BadRequestException("Chính sách mới giống hệt chính sách đang áp dụng, không có gì để đổi.");
        }

        UUID id = UUID.randomUUID();
        Optional<Schedule> replaced = pending();
        replaced.ifPresent(old -> jdbc.update("""
                UPDATE fee_policy_schedules SET status = 'CANCELED', canceled_at = ?, canceled_by_name = ?,
                       cancel_reason = ?, replaced_by = ? WHERE id = ?
                """, now(), actorName,
                "Thay bằng thay đổi mới hẹn ngày " + effectiveAt.atZoneSameInstant(VIETNAM).format(DAY) + ".",
                id, old.id()));
        jdbc.update("""
                INSERT INTO fee_policy_schedules (id, action, policy, before_policy, effective_at, status, reason,
                    created_by, created_by_name, created_at, replaces)
                VALUES (?, ?, CAST(? AS jsonb), CAST(? AS jsonb), ?, 'SCHEDULED', ?, ?, ?, ?, ?)
                """, id, policy == null ? "RESET" : "UPDATE", write(after), write(before), effectiveAt, cleanReason,
                actorId, actorName, now(), replaced.map(Schedule::id).orElse(null));
        history("SCHEDULE", id, actorId, actorName, cleanReason);
        evictCurrent();
        return find(id);
    }

    @Transactional
    public Schedule cancel(UUID id, String reason, UUID actorId, String actorName, int expectedVersion) {
        lock();
        checkVersion(expectedVersion);
        String cleanReason = requireReason(reason);
        Schedule schedule = pending().filter(found -> found.id().equals(id))
                .orElseThrow(() -> new BadRequestException("Không có lịch thay đổi đang chờ với mã này (hoặc đã tới giờ áp dụng)."));
        jdbc.update("""
                UPDATE fee_policy_schedules SET status = 'CANCELED', canceled_at = ?, canceled_by_name = ?, cancel_reason = ?
                WHERE id = ?
                """, now(), actorName, cleanReason, schedule.id());
        history("CANCEL", id, actorId, actorName, cleanReason);
        evictCurrent();
        return find(id);
    }

    /** Ghi APPLIED cho lịch đã tới giờ (chính sách thì đã có hiệu lực từ đúng giờ). */
    @Transactional
    public List<Schedule> applyDue() {
        lock();
        return applyDueLocked();
    }

    private List<Schedule> applyDueLocked() {
        List<Schedule> due = jdbc.query(SELECT_SCHEDULE + " WHERE status = 'SCHEDULED' AND effective_at <= ?",
                this::mapSchedule, now());
        for (Schedule schedule : due) {
            jdbc.update("UPDATE fee_policy_schedules SET status = 'APPLIED', applied_at = ? WHERE id = ?",
                    now(), schedule.id());
            history("APPLY", schedule.id(), schedule.createdBy(), schedule.createdByName(), schedule.reason());
            log.warn("[FEE-POLICY] Đã áp dụng chính sách phí {} (hẹn từ {}).", schedule.id(), schedule.effectiveAt());
        }
        return due;
    }

    /** Các (lịch, mốc) cần gửi thông báo mà chưa gửi, theo thứ tự nên gửi. */
    public List<NoticeTask> pendingNotices() {
        OffsetDateTime now = now();
        Duration reminder = Duration.ofDays(reminderDays);
        List<NoticeTask> tasks = new ArrayList<>();
        List<Schedule> rows = jdbc.query(SELECT_SCHEDULE + """
                 WHERE created_at > ? AND (notified_scheduled_at IS NULL OR notified_reminder_at IS NULL
                    OR notified_applied_at IS NULL OR notified_canceled_at IS NULL)
                 ORDER BY created_at
                """, this::mapSchedule, now.minusDays(120));
        for (Schedule schedule : rows) {
            Map<String, OffsetDateTime> notices = schedule.notices();
            boolean announced = notices.containsKey(STAGE_SCHEDULED);
            if (STATUS_CANCELED.equals(schedule.status()) && !announced) {
                continue; // chưa ai được báo lịch này thì cũng không cần báo huỷ
            }
            if (!announced) {
                tasks.add(new NoticeTask(schedule, STAGE_SCHEDULED));
            }
            if (STATUS_SCHEDULED.equals(schedule.status()) && !notices.containsKey(STAGE_REMINDER)
                    && reminderDays > 0
                    && Duration.between(schedule.createdAt(), schedule.effectiveAt()).compareTo(reminder) > 0
                    && !now.isBefore(schedule.effectiveAt().minus(reminder)) && now.isBefore(schedule.effectiveAt())) {
                tasks.add(new NoticeTask(schedule, STAGE_REMINDER));
            }
            if (STATUS_APPLIED.equals(schedule.status()) && !notices.containsKey(STAGE_APPLIED)) {
                tasks.add(new NoticeTask(schedule, STAGE_APPLIED));
            }
            if (STATUS_CANCELED.equals(schedule.status()) && !notices.containsKey(STAGE_CANCELED)) {
                tasks.add(new NoticeTask(schedule, STAGE_CANCELED));
            }
        }
        return tasks;
    }

    public void markNotified(UUID id, String stage) {
        String column = switch (stage) {
            case STAGE_SCHEDULED -> "notified_scheduled_at";
            case STAGE_REMINDER -> "notified_reminder_at";
            case STAGE_APPLIED -> "notified_applied_at";
            case STAGE_CANCELED -> "notified_canceled_at";
            default -> throw new IllegalArgumentException("Mốc lạ: " + stage);
        };
        jdbc.update("UPDATE fee_policy_schedules SET " + column + " = ? WHERE id = ?", now(), id);
    }

    public Schedule find(UUID id) {
        return jdbc.query(SELECT_SCHEDULE + " WHERE id = ?", this::mapSchedule, id).stream().findFirst()
                .orElseThrow(() -> new ResourceNotFoundException("Không thấy lịch chính sách phí " + id));
    }

    // ------------------------------------------------------------------ kiểm tra

    /** Luật chung cho chính sách nhập từ web; sai thì BadRequestException (thông báo tiếng Việt). */
    public static void validate(FeePolicy policy) {
        MembershipTier[] tiers = MembershipTier.values();
        for (MembershipTier tier : tiers) {
            requireRange(policy.discountRate(tier), BigDecimal.ZERO, MAX_TIER_RATE,
                    "Giảm cước doanh nghiệp hạng " + tier.getLabel());
            requireRange(policy.platformFeeRate(tier), BigDecimal.ZERO, MAX_TIER_RATE,
                    "Phí nền tảng tài xế hạng " + tier.getLabel());
        }
        requireRange(policy.returnFeeRate(), BigDecimal.ZERO, MAX_RETURN_FEE_RATE, "Phí hoàn hàng");
        for (int i = 1; i < tiers.length; i++) {
            if (policy.discountRate(tiers[i]).compareTo(policy.discountRate(tiers[i - 1])) < 0) {
                throw new BadRequestException("Giảm cước hạng " + tiers[i].getLabel()
                        + " không được thấp hơn hạng " + tiers[i - 1].getLabel() + " (hạng cao phải được ưu đãi ít nhất bằng).");
            }
            if (policy.platformFeeRate(tiers[i]).compareTo(policy.platformFeeRate(tiers[i - 1])) > 0) {
                throw new BadRequestException("Phí nền tảng hạng " + tiers[i].getLabel()
                        + " không được cao hơn hạng " + tiers[i - 1].getLabel() + " (hạng cao phải chịu phí thấp nhất bằng).");
            }
        }
    }

    /**
     * Cảnh báo (không chặn): tài xế được trả trên cước gốc nên ưu đãi DN vượt phí
     * nền tảng thì đơn giữa hai hạng đó lỗ — payment-service tự nâng phí cho nền
     * tảng hoà vốn, nhưng tài xế sẽ thấy phí khác bảng. Bảng mặc định cũng đang vậy
     * (Kim cương 8% so với 7%), nên chỉ hiện cho admin cân nhắc.
     */
    public static List<String> warnings(FeePolicy policy) {
        MembershipTier[] tiers = MembershipTier.values();
        BigDecimal maxDiscount = policy.discountRate(tiers[tiers.length - 1]);
        BigDecimal minFee = policy.platformFeeRate(tiers[tiers.length - 1]);
        if (maxDiscount.compareTo(minFee) > 0) {
            return List.of("Giảm cước cao nhất (" + percent(maxDiscount) + ") vượt phí nền tảng thấp nhất ("
                    + percent(minFee) + "): đơn của DN hạng cao nhất giao bởi tài xế hạng cao nhất sẽ bị payment-service "
                    + "nâng phí nền tảng để nền tảng không lỗ (tài xế nhận ít hơn bảng).");
        }
        return List.of();
    }

    private static void requireRange(BigDecimal value, BigDecimal min, BigDecimal max, String label) {
        if (value == null || value.compareTo(min) < 0 || value.compareTo(max) > 0) {
            throw new BadRequestException(label + " phải trong khoảng " + percent(min) + " – " + percent(max) + ".");
        }
    }

    private static String percent(BigDecimal rate) {
        return rate.multiply(BigDecimal.valueOf(100)).stripTrailingZeros().toPlainString().replace('.', ',') + "%";
    }

    // ------------------------------------------------------------------ tiện ích

    private static final String SELECT_SCHEDULE = """
            SELECT id, action, policy::text AS policy, before_policy::text AS before_policy, effective_at, status, reason,
                   created_by, created_by_name, created_at, replaces, replaced_by, canceled_at, canceled_by_name,
                   cancel_reason, applied_at, notified_scheduled_at, notified_reminder_at, notified_applied_at,
                   notified_canceled_at
            FROM fee_policy_schedules""";

    private Schedule mapSchedule(ResultSet rs, int rowNum) throws SQLException {
        Map<String, OffsetDateTime> notices = new LinkedHashMap<>();
        putIfPresent(notices, STAGE_SCHEDULED, rs.getObject("notified_scheduled_at", OffsetDateTime.class));
        putIfPresent(notices, STAGE_REMINDER, rs.getObject("notified_reminder_at", OffsetDateTime.class));
        putIfPresent(notices, STAGE_APPLIED, rs.getObject("notified_applied_at", OffsetDateTime.class));
        putIfPresent(notices, STAGE_CANCELED, rs.getObject("notified_canceled_at", OffsetDateTime.class));
        return new Schedule(
                rs.getObject("id", UUID.class), rs.getString("action"), parse(rs, "policy"), parse(rs, "before_policy"),
                rs.getObject("effective_at", OffsetDateTime.class), rs.getString("status"), rs.getString("reason"),
                rs.getObject("created_by", UUID.class), rs.getString("created_by_name"),
                rs.getObject("created_at", OffsetDateTime.class), rs.getObject("replaces", UUID.class),
                rs.getObject("replaced_by", UUID.class), rs.getObject("canceled_at", OffsetDateTime.class),
                rs.getString("canceled_by_name"), rs.getString("cancel_reason"),
                rs.getObject("applied_at", OffsetDateTime.class), notices);
    }

    private static void putIfPresent(Map<String, OffsetDateTime> map, String key, OffsetDateTime value) {
        if (value != null) {
            map.put(key, value);
        }
    }

    private FeePolicy parse(ResultSet rs, String column) {
        try {
            return FeePolicy.fromJson(json.readValue(rs.getString(column), new TypeReference<Map<String, Object>>() {}));
        } catch (Exception error) {
            throw new IllegalStateException("Chính sách phí lưu trong DB bị hỏng: " + error.getMessage(), error);
        }
    }

    private String write(FeePolicy policy) {
        try {
            return json.writeValueAsString(policy.toJson());
        } catch (Exception error) {
            throw new IllegalStateException(error);
        }
    }

    private void history(String action, UUID scheduleId, UUID actorId, String actorName, String reason) {
        jdbc.update("""
                INSERT INTO fee_policy_history (action, schedule_id, actor_id, actor_name, reason, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """, action, scheduleId, actorId, actorName, reason, now());
    }

    /** Khoá theo giao dịch: hai admin bấm cùng lúc thì người sau thấy đúng phiên bản mới. */
    private void lock() {
        jdbc.execute("SELECT pg_advisory_xact_lock(hashtext('fee_policy_schedules'))");
    }

    private void checkVersion(int expectedVersion) {
        int actual = version();
        if (expectedVersion != actual) {
            throw new ConflictException("Chính sách phí vừa được thay đổi bởi người khác (phiên bản " + expectedVersion
                    + " → " + actual + "). Tải lại trang để xem bản mới nhất trước khi sửa.");
        }
    }

    private static String requireReason(String reason) {
        String clean = reason == null ? "" : reason.trim();
        if (clean.isEmpty()) {
            throw new BadRequestException("Nhập lý do thay đổi (sẽ gửi kèm thông báo cho doanh nghiệp và tài xế).");
        }
        if (clean.length() > 200) {
            throw new BadRequestException("Lý do thay đổi tối đa 200 ký tự.");
        }
        return clean;
    }

    private OffsetDateTime now() {
        return OffsetDateTime.now(clock).withOffsetSameInstant(ZoneOffset.UTC);
    }
}
