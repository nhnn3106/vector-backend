package iuh.fit.se.fleetservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.List;
import java.util.UUID;

/**
 * Mirrors iam-service's fit.iuh.se.iamservice.dto.event.UserAccountLockChangedEvent,
 * published on user.account.lock_changed khi admin khoá / mở khoá một tài khoản.
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class UserAccountLockChangedEvent {
    private UUID userId;
    /** true = vừa bị khoá, false = vừa được mở khoá. */
    private boolean locked;
    private String reason;
    private List<String> roles;
    private UUID actorUserId;
}
