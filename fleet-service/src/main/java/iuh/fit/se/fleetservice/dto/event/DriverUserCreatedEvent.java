package iuh.fit.se.fleetservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.UUID;

@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DriverUserCreatedEvent {
    private UUID userId;
    private String email;
    private String phoneNumber;
    private String displayName;
    private String licenseNumber;
    private String licenseClass;
    /** Số CCCD — fleet giữ bản sao để các trang ops (vd sự cố) hiện được mà không phải gọi iam. */
    private String nationalId;
}
