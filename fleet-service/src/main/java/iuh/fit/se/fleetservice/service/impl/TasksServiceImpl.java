package iuh.fit.se.fleetservice.service.impl;

import java.util.List;
import java.util.UUID;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import iuh.fit.se.fleetservice.dto.tasks.TaskCreateRequest;
import iuh.fit.se.fleetservice.dto.tasks.TaskResponse;
import iuh.fit.se.fleetservice.dto.tasks.TaskStatusUpdateRequest;
import iuh.fit.se.fleetservice.dto.tasks.TaskUpdateRequest;
import iuh.fit.se.fleetservice.entity.Tasks;
import iuh.fit.se.fleetservice.enums.TaskStatus;
import iuh.fit.se.fleetservice.enums.TaskType;
import iuh.fit.se.fleetservice.exception.BusinessRuleViolationException;
import iuh.fit.se.fleetservice.exception.ResourceNotFoundException;
import iuh.fit.se.fleetservice.repository.TasksRepository;
import iuh.fit.se.fleetservice.service.TasksService;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import iuh.fit.se.fleetservice.publisher.FleetEventPublisher;
import iuh.fit.se.fleetservice.dto.event.TaskStatusChangedEvent;

@Slf4j
@Service
@Transactional
@RequiredArgsConstructor
public class TasksServiceImpl implements TasksService {

    private final TasksRepository tasksRepository;
    private final FleetEventPublisher fleetEventPublisher;

    @Override
    public TaskResponse create(TaskCreateRequest request) {
        if (request.getManifestId() != null
                && request.getTaskType() != null
                && tasksRepository.existsByManifestIdAndOrderIdAndTaskType(
                        request.getManifestId(), request.getOrderId(), request.getTaskType())) {
            throw new BusinessRuleViolationException("A task of this type already exists for this manifest and order");
        }

        Tasks task = Tasks.builder()
                .orderId(request.getOrderId())
                .manifestId(request.getManifestId())
                .driverId(request.getDriverId())
                .vehicleId(request.getVehicleId())
                .taskType(request.getTaskType())
                .address(request.getAddress())
                .lat(request.getLat())
                .lng(request.getLng())
                .sequenceOrder(request.getSequenceOrder())
                .status(TaskStatus.ASSIGNED)
                .build();

        return toResponse(tasksRepository.save(task));
    }

    @Override
    public TaskResponse update(UUID id, TaskUpdateRequest request) {
        Tasks task = getTask(id);
        if (request.getManifestId() != null) task.setManifestId(request.getManifestId());
        if (request.getTaskType() != null) task.setTaskType(request.getTaskType());
        if (request.getAddress() != null) task.setAddress(request.getAddress());
        if (request.getLat() != null) task.setLat(request.getLat());
        if (request.getLng() != null) task.setLng(request.getLng());
        if (request.getSequenceOrder() != null) task.setSequenceOrder(request.getSequenceOrder());

        return toResponse(tasksRepository.save(task));
    }

    @Override
    public TaskResponse updateStatus(UUID id, TaskStatusUpdateRequest request) {
        // ManifestStop in dispatcher-service is the operational source of
        // truth. Allowing the legacy Fleet projection to accept ARRIVED would
        // bypass its server-side driver ownership and geofence checks.
        if (request.getStatus() == TaskStatus.ARRIVED) {
            throw new BusinessRuleViolationException(
                    "ARRIVED must be confirmed through the authenticated manifest stop endpoint");
        }
        Tasks task = getTask(id);
        TaskStatus previousStatus = task.getStatus();
        validateTransition(previousStatus, request.getStatus());
        task.setStatus(request.getStatus());
        Tasks updatedTask = tasksRepository.save(task);

        publishTaskStatusChangedEvent(updatedTask, previousStatus);

        return toResponse(updatedTask);
    }

    private void publishTaskStatusChangedEvent(Tasks task, TaskStatus previousStatus) {
        try {
            TaskStatusChangedEvent event = TaskStatusChangedEvent.builder()
                    .taskId(task.getId())
                    .orderId(task.getOrderId())
                    .manifestId(task.getManifestId())
                    .taskType(task.getTaskType() != null ? task.getTaskType().name() : null)
                    .previousStatus(previousStatus != null ? previousStatus.name() : null)
                    .newStatus(task.getStatus() != null ? task.getStatus().name() : null)
                    .timestamp(java.time.LocalDateTime.now())
                    .build();
            fleetEventPublisher.publishTaskStatusChanged(event);
        } catch (Exception e) {
            log.error("Failed to publish TaskStatusChangedEvent for task {}: {}", task.getId(), e.getMessage(), e);
        }
    }

    @Override
    @Transactional(readOnly = true)
    public TaskResponse findById(UUID id) {
        return toResponse(getTask(id));
    }

    @Override
    @Transactional(readOnly = true)
    public List<TaskResponse> findAll(TaskStatus status, TaskType taskType, UUID manifestId, UUID orderId) {
        if (orderId != null) {
            return findByOrderId(orderId);
        }
        if (manifestId != null) {
            return findByManifestId(manifestId);
        }
        if (status != null) {
            return tasksRepository.findByStatus(status).stream().map(this::toResponse).toList();
        }
        if (taskType != null) {
            return tasksRepository.findByTaskType(taskType).stream().map(this::toResponse).toList();
        }
        return tasksRepository.findAll().stream().map(this::toResponse).toList();
    }

    @Override
    @Transactional(readOnly = true)
    public List<TaskResponse> findByOrderId(UUID orderId) {
        return tasksRepository.findByOrderId(orderId).stream().map(this::toResponse).toList();
    }

    @Override
    @Transactional(readOnly = true)
    public List<TaskResponse> findByManifestId(UUID manifestId) {
        return tasksRepository.findByManifestId(manifestId).stream().map(this::toResponse).toList();
    }

    private Tasks getTask(UUID id) {
        return tasksRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Task not found: " + id));
    }

    private TaskResponse toResponse(Tasks task) {
        return TaskResponse.builder()
                .id(task.getId())
                .manifestId(task.getManifestId())
                .orderId(task.getOrderId())
                .driverId(task.getDriverId())
                .vehicleId(task.getVehicleId())
                .taskType(task.getTaskType())
                .address(task.getAddress())
                .lat(task.getLat())
                .lng(task.getLng())
                .sequenceOrder(task.getSequenceOrder())
                .status(task.getStatus())
                .createdAt(task.getCreatedAt())
                .updatedAt(task.getUpdatedAt())
                .build();
    }

    private void validateTransition(TaskStatus current, TaskStatus next) {
        if (current == next) {
            return;
        }
        if (current == TaskStatus.SUCCESS || current == TaskStatus.FAILED || current == TaskStatus.CANCELLED) {
            throw new BusinessRuleViolationException("Completed or cancelled task cannot change status");
        }

        boolean allowed = switch (current) {
            case ASSIGNED -> next == TaskStatus.EN_ROUTE || next == TaskStatus.FAILED || next == TaskStatus.CANCELLED;
            case EN_ROUTE -> next == TaskStatus.ARRIVED || next == TaskStatus.FAILED || next == TaskStatus.CANCELLED;
            case ARRIVED -> next == TaskStatus.SUCCESS || next == TaskStatus.FAILED || next == TaskStatus.CANCELLED;
            default -> false;
        };

        if (!allowed) {
            throw new BusinessRuleViolationException("Invalid task status transition from " + current + " to " + next);
        }
    }
}
