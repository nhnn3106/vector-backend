package fit.iuh.se.storageservice.stamp;

import fit.iuh.se.storageservice.service.S3Service;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

/**
 * Đóng dấu thông tin lên ảnh bằng chứng lấy/giao hàng.
 *
 * Luồng: app PUT ảnh gốc lên S3 bằng presigned URL như cũ, rồi gọi endpoint đóng
 * dấu. Service đọc ảnh gốc, vẽ khối chữ, ghi ra key {@code ...-stamped.jpg} cạnh
 * ảnh gốc và trả URL đó để app gửi kèm khi hoàn tất điểm dừng. Ảnh gốc giữ nguyên.
 * Gọi lại với cùng ảnh trả ngay URL đã có (outbox của app có thể gửi lại).
 *
 * Giới hạn tài nguyên: tối đa {@code maxConcurrent} ảnh được giải nén cùng lúc,
 * ảnh tới sau xếp hàng chờ; chờ quá lâu thì trả 503 để app tự thử lại.
 */
@Service
public class EvidenceStampService {

    private static final Logger log = LoggerFactory.getLogger(EvidenceStampService.class);

    static final long MAX_ORIGINAL_BYTES = 20L * 1024 * 1024;
    /** Ảnh vừa chụp (trong khoảng này) thì lấy toạ độ hiện tại từ location-service. */
    static final Duration LIVE_LOCATION_WINDOW = Duration.ofMinutes(3);
    /** Giờ chụp app gửi lên chỉ được tin trong khoảng này, ngoài ra dùng giờ server. */
    static final Duration MAX_CAPTURE_AGE = Duration.ofDays(7);
    static final Duration MAX_CLOCK_SKEW = Duration.ofMinutes(2);

    private static final List<String> STAMPABLE_STOP_STATUSES = List.of("ARRIVED", "IN_PROGRESS", "SUCCESS", "COMPLETED", "FAILED");

    public record StampRequest(String fileUrl, String manifestId, String stopId, String capturedAt,
                               Double latitude, Double longitude, String outcome) {
    }

    private final S3Service s3Service;
    private final EvidenceStampContextClient context;
    private final Semaphore permits;
    private final long acquireTimeoutMs;
    private final Clock clock;

    @org.springframework.beans.factory.annotation.Autowired
    public EvidenceStampService(S3Service s3Service, EvidenceStampContextClient context,
                                @Value("${app.evidence-stamp.max-concurrent:2}") int maxConcurrent,
                                @Value("${app.evidence-stamp.acquire-timeout-ms:20000}") long acquireTimeoutMs) {
        this(s3Service, context, maxConcurrent, acquireTimeoutMs, Clock.systemUTC());
    }

    EvidenceStampService(S3Service s3Service, EvidenceStampContextClient context, int maxConcurrent,
                         long acquireTimeoutMs, Clock clock) {
        this.s3Service = s3Service;
        this.context = context;
        this.permits = new Semaphore(Math.max(1, maxConcurrent), true);
        this.acquireTimeoutMs = acquireTimeoutMs;
        this.clock = clock;
    }

    public String stamp(String userId, String authorizationHeader, StampRequest request) {
        if (request == null || isBlank(request.fileUrl()) || isBlank(request.manifestId()) || isBlank(request.stopId())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Thiếu fileUrl, manifestId hoặc stopId");
        }
        String originalKey;
        try {
            originalKey = s3Service.ownedOriginalEvidenceKey(request.fileUrl(), userId);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        }
        String stampedKey = S3Service.stampedKeyOf(originalKey);
        if (s3Service.evidenceExists(stampedKey)) {
            return s3Service.fileUrlOf(stampedKey);
        }

        EvidenceStampContextClient.Driver driver = context.driverOfUser(userId, authorizationHeader);
        EvidenceStampContextClient.Stop stop = context.stop(request.manifestId(), request.stopId(), authorizationHeader);
        if (stop.driverId() == null || !stop.driverId().equals(driver.id())) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Chuyến này không phải của tài xế");
        }
        if (stop.status() != null && !STAMPABLE_STOP_STATUSES.contains(stop.status())) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Điểm dừng không còn nhận ảnh bằng chứng");
        }

        Instant now = clock.instant();
        Instant capturedAt = trustedCaptureTime(request.capturedAt(), now);
        EvidenceStampContextClient.Coordinates where = null;
        if (Duration.between(capturedAt, now).compareTo(LIVE_LOCATION_WINDOW) <= 0) {
            where = context.currentLocation(driver.id());
        }
        if (where == null && validCoordinates(request.latitude(), request.longitude())) {
            // Ảnh chụp lúc mất mạng, gửi lại sau: dùng toạ độ app đã lấy từ
            // location-service ngay lúc chụp.
            where = new EvidenceStampContextClient.Coordinates(request.latitude(), request.longitude());
        }

        String vehicleId = stop.vehicleId() != null ? stop.vehicleId() : driver.currentVehicleId();
        List<String> lines = EvidenceStampLines.build(new EvidenceStampLines.Info(
                stop.stopType(),
                "FAILED".equalsIgnoreCase(request.outcome()),
                capturedAt,
                where == null ? null : where.latitude(),
                where == null ? null : where.longitude(),
                stop.address(),
                stop.packageCodes(),
                stop.orderCode(),
                driver.fullName(),
                context.plateNumber(vehicleId, authorizationHeader)));

        renderAndStore(originalKey, stampedKey, lines);
        return s3Service.fileUrlOf(stampedKey);
    }

    private void renderAndStore(String originalKey, String stampedKey, List<String> lines) {
        boolean acquired;
        try {
            acquired = permits.tryAcquire(acquireTimeoutMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Máy chủ đang bận, thử lại sau");
        }
        if (!acquired) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Máy chủ đang bận, thử lại sau");
        }
        long started = System.nanoTime();
        try {
            byte[] original = s3Service.readEvidence(originalKey, MAX_ORIGINAL_BYTES);
            long downloaded = System.nanoTime();
            byte[] stamped = EvidenceStampRenderer.render(original, lines);
            long rendered = System.nanoTime();
            s3Service.putEvidenceJpeg(stampedKey, stamped);
            log.info("Stamped evidence {} ({} -> {} bytes): S3 read {} ms, render {} ms, S3 write {} ms", stampedKey,
                    original.length, stamped.length, (downloaded - started) / 1_000_000,
                    (rendered - downloaded) / 1_000_000, (System.nanoTime() - rendered) / 1_000_000);
        } catch (S3Service.EvidenceTooLargeException e) {
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, e.getMessage());
        } catch (EvidenceStampRenderer.UnsupportedImageException e) {
            throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_CONTENT, e.getMessage());
        } catch (software.amazon.awssdk.services.s3.model.NoSuchKeyException e) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Chưa thấy ảnh gốc trên kho lưu trữ");
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_CONTENT, "Không xử lý được ảnh");
        } finally {
            permits.release();
        }
    }

    static Instant trustedCaptureTime(String capturedAt, Instant now) {
        if (isBlank(capturedAt)) {
            return now;
        }
        try {
            Instant parsed = Instant.parse(capturedAt);
            if (parsed.isAfter(now.plus(MAX_CLOCK_SKEW)) || parsed.isBefore(now.minus(MAX_CAPTURE_AGE))) {
                return now;
            }
            return parsed.isAfter(now) ? now : parsed;
        } catch (RuntimeException e) {
            return now;
        }
    }

    static boolean validCoordinates(Double latitude, Double longitude) {
        return latitude != null && longitude != null
                && Double.isFinite(latitude) && Double.isFinite(longitude)
                && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
                && !(latitude == 0 && longitude == 0);
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}
