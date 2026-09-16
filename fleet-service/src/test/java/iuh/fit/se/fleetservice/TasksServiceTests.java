package iuh.fit.se.fleetservice;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.annotation.Transactional;

import iuh.fit.se.fleetservice.dto.tasks.TaskCreateRequest;
import iuh.fit.se.fleetservice.dto.tasks.TaskStatusUpdateRequest;
import iuh.fit.se.fleetservice.enums.TaskStatus;
import iuh.fit.se.fleetservice.enums.TaskType;
import iuh.fit.se.fleetservice.service.TasksService;

@SpringBootTest
class TasksServiceTests {

    @Autowired
    private TasksService tasksService;

    @Test
    @Transactional
    void createAndAdvanceTaskStatus() {
        TaskCreateRequest request = new TaskCreateRequest();
        request.setOrderId(UUID.randomUUID());
        request.setManifestId(UUID.randomUUID());
        request.setTaskType(TaskType.PICKUP);
        request.setAddress("123 Main St");
        request.setLat(10.123);
        request.setLng(106.123);
        request.setSequenceOrder(1);

        var created = tasksService.create(request);
        assertThat(created.getStatus()).isEqualTo(TaskStatus.ASSIGNED);

        TaskStatusUpdateRequest updateRequest = new TaskStatusUpdateRequest();
        updateRequest.setStatus(TaskStatus.EN_ROUTE);

        var updated = tasksService.updateStatus(created.getId(), updateRequest);
        assertThat(updated.getStatus()).isEqualTo(TaskStatus.EN_ROUTE);

        TaskStatusUpdateRequest arrivalRequest = new TaskStatusUpdateRequest();
        arrivalRequest.setStatus(TaskStatus.ARRIVED);
        org.junit.jupiter.api.Assertions.assertThrows(
                iuh.fit.se.fleetservice.exception.BusinessRuleViolationException.class,
                () -> tasksService.updateStatus(created.getId(), arrivalRequest)
        );
    }

    @Test
    @Transactional
    void cancelledTaskTransition() {
        TaskCreateRequest request = new TaskCreateRequest();
        request.setOrderId(UUID.randomUUID());
        request.setManifestId(UUID.randomUUID());
        request.setTaskType(TaskType.DELIVERY);
        request.setAddress("456 Delivery Rd");
        request.setLat(10.789);
        request.setLng(106.789);
        request.setSequenceOrder(2);

        var created = tasksService.create(request);
        assertThat(created.getStatus()).isEqualTo(TaskStatus.ASSIGNED);

        TaskStatusUpdateRequest updateRequest = new TaskStatusUpdateRequest();
        updateRequest.setStatus(TaskStatus.CANCELLED);

        var updated = tasksService.updateStatus(created.getId(), updateRequest);
        assertThat(updated.getStatus()).isEqualTo(TaskStatus.CANCELLED);

        // Verification: Further transition from CANCELLED is prohibited
        TaskStatusUpdateRequest invalidUpdateRequest = new TaskStatusUpdateRequest();
        invalidUpdateRequest.setStatus(TaskStatus.EN_ROUTE);

        org.junit.jupiter.api.Assertions.assertThrows(
                iuh.fit.se.fleetservice.exception.BusinessRuleViolationException.class,
                () -> tasksService.updateStatus(created.getId(), invalidUpdateRequest)
        );
    }
}
