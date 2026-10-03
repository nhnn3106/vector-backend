package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.SlaPolicyProperties;
import fit.iuh.se.orderservice.entities.FailedDeliveryAttempt;
import fit.iuh.se.orderservice.enums.*;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.repositories.FailedDeliveryAttemptRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@Service
@RequiredArgsConstructor
public class FailedDeliveryAttemptService {
    private final FailedDeliveryAttemptRepository repository;
    private final SlaPolicyProperties policyProperties;

    public record RecordAttemptCommand(
            UUID orderId,
            UUID shipmentUnitId,
            UUID deliveryCycleId,
            UUID deliveryStopId,
            UUID manifestId,
            UUID driverId,
            FailedDeliveryReason reasonCode,
            LocalDateTime reportedAt,
            LocalDateTime attemptedAt,
            String actorType,
            UUID actorId,
            Map<String, Object> gpsContext,
            Map<String, Object> contextReferences,
            List<String> evidenceReferences,
            DelayFaultParty delayFaultParty,
            DelayAttributionStatus attributionStatus,
            String idempotencyKey,
            String requestFingerprint
    ) {
    }

    @Transactional
    public FailedDeliveryAttempt record(RecordAttemptCommand command) {
        validate(command);
        FailedDeliveryAttempt existing = repository.findByIdempotencyKey(command.idempotencyKey()).orElse(null);
        if (existing != null) {
            assertSameFingerprint(existing, command.requestFingerprint());
            return existing;
        }

        int lastBusinessAttempt = repository
                .findFirstByShipmentUnitIdAndDeliveryCycleIdAndCountsTowardAttemptLimitTrueOrderByAttemptNumberDesc(
                        command.shipmentUnitId(), command.deliveryCycleId())
                .map(FailedDeliveryAttempt::getAttemptNumber)
                .orElse(0);
        boolean countsTowardLimit = command.reasonCode().consumesBusinessAttempt();
        int attemptNumber = countsTowardLimit ? lastBusinessAttempt + 1 : Math.max(1, lastBusinessAttempt);
        if (countsTowardLimit && attemptNumber > policyProperties.getMaxBusinessDeliveryAttempts()) {
            throw new ConflictException("Maximum business delivery attempts reached for shipment unit");
        }

        FailedDeliveryAttempt attempt = FailedDeliveryAttempt.builder()
                .attemptId(UUID.randomUUID())
                .orderId(command.orderId())
                .shipmentUnitId(command.shipmentUnitId())
                .deliveryCycleId(command.deliveryCycleId())
                .deliveryStopId(command.deliveryStopId())
                .manifestId(command.manifestId())
                .driverId(command.driverId())
                .attemptNumber(attemptNumber)
                .countsTowardAttemptLimit(countsTowardLimit)
                .reasonCode(command.reasonCode())
                .reportedAt(command.reportedAt())
                .attemptedAt(command.attemptedAt())
                .actorType(command.actorType().trim())
                .actorId(command.actorId())
                .gpsContext(command.gpsContext() == null ? Map.of() : Map.copyOf(command.gpsContext()))
                .contextReferences(command.contextReferences() == null ? Map.of() : Map.copyOf(command.contextReferences()))
                .evidenceReferences(command.evidenceReferences() == null ? List.of() : List.copyOf(command.evidenceReferences()))
                .delayFaultParty(command.delayFaultParty())
                .attributionStatus(command.attributionStatus())
                .attemptStatus(FailedDeliveryAttemptStatus.REPORTED)
                .policyVersion(policyProperties.getPolicyVersion())
                .idempotencyKey(command.idempotencyKey().trim())
                .requestFingerprint(command.requestFingerprint())
                .build();
        try {
            return repository.saveAndFlush(attempt);
        } catch (DataIntegrityViolationException concurrentInsert) {
            FailedDeliveryAttempt winner = repository.findByIdempotencyKey(command.idempotencyKey())
                    .orElseThrow(() -> concurrentInsert);
            assertSameFingerprint(winner, command.requestFingerprint());
            return winner;
        }
    }

    private void assertSameFingerprint(FailedDeliveryAttempt existing, String fingerprint) {
        if (!existing.getRequestFingerprint().equals(fingerprint)) {
            throw new ConflictException("Idempotency key was already used with a different failed-attempt request");
        }
    }

    private void validate(RecordAttemptCommand command) {
        if (command == null
                || command.orderId() == null
                || command.shipmentUnitId() == null
                || command.deliveryCycleId() == null
                || command.deliveryStopId() == null
                || command.reasonCode() == null
                || command.reportedAt() == null
                || command.attemptedAt() == null
                || command.actorType() == null
                || command.actorType().isBlank()
                || command.delayFaultParty() == null
                || command.attributionStatus() == null
                || command.idempotencyKey() == null
                || command.idempotencyKey().isBlank()
                || command.idempotencyKey().length() > 160
                || command.requestFingerprint() == null
                || !command.requestFingerprint().matches("[0-9a-f]{64}")) {
            throw new IllegalArgumentException("Invalid failed-delivery attempt contract");
        }
    }
}
