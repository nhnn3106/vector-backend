package fit.iuh.se.orderservice.service;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import fit.iuh.se.orderservice.dto.response.PublicOrderTrackingResponse.DeliveryDriver;
import fit.iuh.se.orderservice.client.FleetGateway;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Tên gọi + biển số của tài xế đang giao, cho trang theo dõi công khai.
 *
 * <p>Trang đó không cần đăng nhập nên mỗi lượt mở/tự làm mới đều tới đây: dùng
 * timeout ngắn và cache trong bộ nhớ để một link bị mở liên tục không biến
 * thành tải dồn sang fleet-service. Mọi lỗi đều trả rỗng — thiếu thẻ tài xế
 * không được làm hỏng cả trang theo dõi.
 */
@Slf4j
@Component
public class TrackingDriverDirectory {
    private static final Duration HIT_TTL = Duration.ofMinutes(5);
    /** Lỗi/không tìm thấy cũng cache một lúc, tránh gọi lại fleet mỗi lượt làm mới. */
    private static final Duration MISS_TTL = Duration.ofSeconds(30);
    private static final int MAX_ENTRIES = 2_000;

    private final FleetGateway fleetGateway;
    private final Clock clock;
    private final Map<UUID, CachedCard> cache = new ConcurrentHashMap<>();

    public TrackingDriverDirectory(FleetGateway fleetGateway) {
        this.fleetGateway = fleetGateway;
        this.clock = Clock.systemUTC();
    }

    public Optional<DeliveryDriver> find(UUID fleetDriverId) {
        if (fleetDriverId == null) {
            return Optional.empty();
        }
        Instant now = clock.instant();
        CachedCard cached = cache.get(fleetDriverId);
        if (cached != null && cached.expiresAt().isAfter(now)) {
            return Optional.ofNullable(cached.card());
        }
        DeliveryDriver card = fetch(fleetDriverId);
        if (cache.size() >= MAX_ENTRIES) {
            cache.clear();
        }
        cache.put(fleetDriverId, new CachedCard(card, now.plus(card != null ? HIT_TTL : MISS_TTL)));
        return Optional.ofNullable(card);
    }

    private DeliveryDriver fetch(UUID fleetDriverId) {
        try {
            FleetDriver driver = fleetGateway.trackingDriver(fleetDriverId, FleetDriver.class);
            if (driver == null) {
                return null;
            }
            String plate = null;
            if (driver.currentVehicleId() != null) {
                FleetVehicle vehicle = fleetGateway.trackingVehicle(driver.currentVehicleId(), FleetVehicle.class);
                plate = vehicle != null && StringUtils.hasText(vehicle.plateNumber())
                        ? vehicle.plateNumber().trim()
                        : null;
            }
            String name = givenName(driver.fullName());
            if (name == null && plate == null) {
                return null;
            }
            return DeliveryDriver.builder().name(name).plateNumber(plate).build();
        } catch (Exception e) {
            log.warn("Không lấy được thông tin tài xế {} cho trang theo dõi: {}", fleetDriverId, e.getMessage());
            return null;
        }
    }

    /** Tên gọi của người Việt là từ cuối: "Nguyễn Văn An" -> "An". */
    static String givenName(String fullName) {
        if (!StringUtils.hasText(fullName)) {
            return null;
        }
        String[] parts = fullName.trim().split("\\s+");
        return parts[parts.length - 1];
    }

    private record CachedCard(DeliveryDriver card, Instant expiresAt) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    private record FleetDriver(String fullName, UUID currentVehicleId) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    private record FleetVehicle(String plateNumber) {
    }
}
