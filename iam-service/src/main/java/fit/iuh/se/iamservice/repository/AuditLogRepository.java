package fit.iuh.se.iamservice.repository;

import fit.iuh.se.iamservice.model.AuditLog;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface AuditLogRepository extends JpaRepository<AuditLog, UUID> {

    List<AuditLog> findByTargetTypeAndTargetIdAndActionInOrderByCreatedAtDesc(
            String targetType, UUID targetId, Collection<String> actions);
}
