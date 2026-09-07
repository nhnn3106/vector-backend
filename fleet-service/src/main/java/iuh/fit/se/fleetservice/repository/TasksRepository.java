package iuh.fit.se.fleetservice.repository;

import java.util.List;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;

import iuh.fit.se.fleetservice.entity.Tasks;
import iuh.fit.se.fleetservice.enums.TaskStatus;
import iuh.fit.se.fleetservice.enums.TaskType;

public interface TasksRepository extends JpaRepository<Tasks, UUID> {
    List<Tasks> findByOrderId(UUID orderId);

    boolean existsByManifestIdAndOrderIdAndTaskType(UUID manifestId, UUID orderId, TaskType taskType);

    List<Tasks> findByManifestId(UUID manifestId);

    List<Tasks> findByStatus(TaskStatus status);

    List<Tasks> findByTaskType(TaskType taskType);

    long countByStatus(TaskStatus status);

    /** Tasks not yet finished for a driver — used to find what an accident interrupts. */
    List<Tasks> findByDriverIdAndStatusNotIn(UUID driverId, List<TaskStatus> statuses);
}
