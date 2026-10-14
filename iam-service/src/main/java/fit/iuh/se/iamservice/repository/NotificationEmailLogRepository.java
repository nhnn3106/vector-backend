package fit.iuh.se.iamservice.repository;

import fit.iuh.se.iamservice.model.NotificationEmailLog;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface NotificationEmailLogRepository extends JpaRepository<NotificationEmailLog, UUID> {

    List<NotificationEmailLog> findByBroadcastIdAndUserIdIn(String broadcastId, Collection<UUID> userIds);

    long countByStatusAndCreatedAtGreaterThanEqual(NotificationEmailLog.Status status, Instant since);
}
