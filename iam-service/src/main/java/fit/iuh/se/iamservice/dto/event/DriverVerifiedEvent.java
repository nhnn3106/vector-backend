package fit.iuh.se.iamservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.UUID;

@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DriverVerifiedEvent {
    private UUID userId;
    private UUID driverId;
    private String role;
    private String verifyStatus;
    /** Admin xác nhận năng lực lạnh của xe (chỉ có ý nghĩa khi APPROVED và xe khai là xe lạnh). */
    private Boolean refrigerationVerified;
}
