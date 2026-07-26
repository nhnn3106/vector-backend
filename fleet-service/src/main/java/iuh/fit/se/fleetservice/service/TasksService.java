package iuh.fit.se.fleetservice.service;

import java.util.List;
import java.util.UUID;

import iuh.fit.se.fleetservice.dto.tasks.TaskCreateRequest;
import iuh.fit.se.fleetservice.dto.tasks.TaskResponse;
import iuh.fit.se.fleetservice.dto.tasks.TaskStatusUpdateRequest;
import iuh.fit.se.fleetservice.dto.tasks.TaskUpdateRequest;
import iuh.fit.se.fleetservice.enums.TaskStatus;
import iuh.fit.se.fleetservice.enums.TaskType;

public interface TasksService {
    TaskResponse create(TaskCreateRequest request);
    TaskResponse update(UUID id, TaskUpdateRequest request);
    TaskResponse updateStatus(UUID id, TaskStatusUpdateRequest request);
    TaskResponse findById(UUID id);
    List<TaskResponse> findAll(TaskStatus status, TaskType taskType, UUID manifestId, UUID orderId);
    List<TaskResponse> findByOrderId(UUID orderId);
    List<TaskResponse> findByManifestId(UUID manifestId);
}