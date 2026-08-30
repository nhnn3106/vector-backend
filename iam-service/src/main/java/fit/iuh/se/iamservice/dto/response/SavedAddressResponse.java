package fit.iuh.se.iamservice.dto.response;

import lombok.Builder;
import lombok.Value;

import java.time.Instant;
import java.util.UUID;

@Value
@Builder
public class SavedAddressResponse {
    UUID id;
    String label;
    String recipientName;
    String recipientPhone;
    String address;
    Double latitude;
    Double longitude;
    boolean isDefault;
    Instant createdAt;
}
