package iuh.fit.se.fleetservice.controller;

import java.util.List;
import java.util.UUID;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import iuh.fit.se.fleetservice.dto.tasks.TaskCreateRequest;
import iuh.fit.se.fleetservice.dto.tasks.TaskResponse;
import iuh.fit.se.fleetservice.dto.tasks.TaskStatusUpdateRequest;
import iuh.fit.se.fleetservice.dto.tasks.TaskUpdateRequest;
import iuh.fit.se.fleetservice.enums.TaskStatus;
import iuh.fit.se.fleetservice.enums.TaskType;
import iuh.fit.se.fleetservice.service.TasksService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;

@RestController
@RequestMapping("/api/v1/tasks")
@Tag(name = "Tasks", description = "APIs for delivery task lifecycle, order assignment tracking, and task status updates.")
public class TasksController {

    private final TasksService tasksService;

    public TasksController(TasksService tasksService) {
        this.tasksService = tasksService;
    }

    @PostMapping
    @Operation(summary = "Create task", description = "Create a new delivery/pickup task linked to a manifest or order.")
    public ResponseEntity<TaskResponse> create(@Valid @RequestBody TaskCreateRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(tasksService.create(request));
    }

    @PutMapping("/{id}")
    @Operation(summary = "Update task details", description = "Update attributes of a task (task type, planned times, addresses).")
    public ResponseEntity<TaskResponse> update(@PathVariable UUID id, @RequestBody TaskUpdateRequest request) {
        return ResponseEntity.ok(tasksService.update(id, request));
    }

    @PatchMapping("/{id}/status")
    @Operation(summary = "Update task status", description = "Advance the task through its lifecycle (e.g., ASSIGNED, IN_PROGRESS, COMPLETED, FAILED).")
    public ResponseEntity<TaskResponse> updateStatus(@PathVariable UUID id, @Valid @RequestBody TaskStatusUpdateRequest request) {
        return ResponseEntity.ok(tasksService.updateStatus(id, request));
    }

    @GetMapping
    @Operation(summary = "Search tasks", description = "Query tasks with optional filters like status, type, manifestId, or orderId.")
    public ResponseEntity<List<TaskResponse>> findAll(
            @RequestParam(required = false) TaskStatus status,
            @RequestParam(required = false) TaskType taskType,
            @RequestParam(required = false) UUID manifestId,
            @RequestParam(required = false) UUID orderId) {
        return ResponseEntity.ok(tasksService.findAll(status, taskType, manifestId, orderId));
    }

    @GetMapping("/{id}")
    @Operation(summary = "Get task by ID", description = "Retrieve details of a single task by its UUID.")
    public ResponseEntity<TaskResponse> findById(@PathVariable UUID id) {
        return ResponseEntity.ok(tasksService.findById(id));
    }

    @GetMapping("/by-order/{orderId}")
    @Operation(summary = "Get tasks by Order ID", description = "Retrieve all tasks associated with a specific order.")
    public ResponseEntity<List<TaskResponse>> findByOrderId(@PathVariable UUID orderId) {
        return ResponseEntity.ok(tasksService.findByOrderId(orderId));
    }

    @GetMapping("/by-manifest/{manifestId}")
    @Operation(summary = "Get tasks by Manifest ID", description = "Retrieve all tasks grouped under a specific manifest.")
    public ResponseEntity<List<TaskResponse>> findByManifestId(@PathVariable UUID manifestId) {
        return ResponseEntity.ok(tasksService.findByManifestId(manifestId));
    }
}