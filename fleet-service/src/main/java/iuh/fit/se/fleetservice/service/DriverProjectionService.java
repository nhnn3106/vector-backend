package iuh.fit.se.fleetservice.service;

import iuh.fit.se.fleetservice.dto.event.DriverUserCreatedEvent;
import iuh.fit.se.fleetservice.dto.event.DriverVerifiedEvent;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.enums.DriverVerifyStatus;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.util.Optional;
import java.util.UUID;

@Service
@RequiredArgsConstructor
public class DriverProjectionService {

    public enum ProjectionResult {
        CREATED,
        UPDATED,
        IGNORED_DUPLICATE,
        PRESERVED_APPROVED
    }

    private final DriversRepository driversRepository;

    @Transactional
    public ProjectionResult applyCreated(DriverUserCreatedEvent event) {
        requireUserId(event != null ? event.getUserId() : null, "user.driver.created");
        Optional<Drivers> before = driversRepository.findByUserId(event.getUserId());
        driversRepository.upsertCreatedProjection(UUID.randomUUID(), event.getUserId(),
                normalized(event.getDisplayName()), normalized(event.getPhoneNumber()),
                normalized(event.getLicenseNumber()), normalized(event.getLicenseClass()),
                normalized(event.getNationalId()));
        Drivers after = driversRepository.findByUserId(event.getUserId())
                .orElseThrow(() -> new IllegalStateException("Driver projection upsert did not persist."));

        if (before.isEmpty()) return ProjectionResult.CREATED;
        if (before.get().getVerifyStatus() == DriverVerifyStatus.APPROVED) {
            return ProjectionResult.PRESERVED_APPROVED;
        }
        return profileChanged(before.get(), after)
                ? ProjectionResult.UPDATED : ProjectionResult.IGNORED_DUPLICATE;
    }

    @Transactional
    public ProjectionResult applyVerified(DriverVerifiedEvent event) {
        requireUserId(event != null ? event.getUserId() : null, "user.driver.verified");
        if ("DRIVER".equals(event.getRole()) && "REJECTED".equals(event.getVerifyStatus())) {
            return applyRejected(event);
        }
        if (!"DRIVER".equals(event.getRole()) || !"APPROVED".equals(event.getVerifyStatus())) {
            throw new IllegalArgumentException("user.driver.verified requires role=DRIVER and verifyStatus=APPROVED or REJECTED.");
        }
        Optional<Drivers> before = driversRepository.findByUserId(event.getUserId());
        driversRepository.upsertApprovedProjection(UUID.randomUUID(), event.getUserId());
        if (before.isEmpty()) return ProjectionResult.CREATED;
        return before.get().getVerifyStatus() == DriverVerifyStatus.APPROVED
                ? ProjectionResult.IGNORED_DUPLICATE : ProjectionResult.UPDATED;
    }

    /**
     * Admin từ chối / thu hồi KYC: tài xế không còn được nhận chuyến. Đang rảnh
     * (AVAILABLE) thì chuyển OFFLINE; đang chạy chuyến (BUSY) thì để hoàn tất chuyến
     * dở - updateStatus sẽ chặn không cho bật nhận chuyến lại.
     */
    private ProjectionResult applyRejected(DriverVerifiedEvent event) {
        Optional<Drivers> driver = driversRepository.findByUserId(event.getUserId());
        if (driver.isEmpty()) {
            return ProjectionResult.IGNORED_DUPLICATE;
        }
        Drivers projection = driver.get();
        if (projection.getVerifyStatus() == DriverVerifyStatus.REJECTED) {
            return ProjectionResult.IGNORED_DUPLICATE;
        }
        projection.setVerifyStatus(DriverVerifyStatus.REJECTED);
        if (projection.getStatus() == iuh.fit.se.fleetservice.enums.DriverStatus.AVAILABLE) {
            projection.setStatus(iuh.fit.se.fleetservice.enums.DriverStatus.OFFLINE);
        }
        driversRepository.save(projection);
        return ProjectionResult.UPDATED;
    }

    @Transactional(readOnly = true)
    public Drivers requireProjection(UUID userId) {
        return driversRepository.findByUserId(userId)
                .orElseThrow(() -> new IllegalStateException("Driver projection not found after upsert."));
    }

    private void requireUserId(UUID userId, String eventType) {
        if (userId == null) {
            throw new IllegalArgumentException(eventType + " requires userId.");
        }
    }

    private String normalized(String value) {
        return StringUtils.hasText(value) ? value.trim() : null;
    }

    private boolean profileChanged(Drivers before, Drivers after) {
        return !java.util.Objects.equals(before.getFullName(), after.getFullName())
                || !java.util.Objects.equals(before.getPhoneNumber(), after.getPhoneNumber())
                || !java.util.Objects.equals(before.getLicenseNumber(), after.getLicenseNumber())
                || !java.util.Objects.equals(before.getLicenseClass(), after.getLicenseClass())
                || !java.util.Objects.equals(before.getNationalId(), after.getNationalId());
    }
}
