package fit.iuh.se.iamservice.dto.response;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Builder;
import lombok.Getter;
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
    // Lombok @Value sinh getter isDefault() cho field boolean này; Jackson tự
    // bỏ tiền tố "is" khi suy tên JSON từ getter nên serialize thành "default"
    // thay vì "isDefault". @JsonProperty phải gắn lên chính getter được sinh
    // (qua onMethod_) — gắn trên field sẽ tạo thêm một property "isDefault"
    // song song thay vì thay thế "default", làm JSON có cả hai key.
    @Getter(onMethod_ = @__(@JsonProperty("isDefault")))
    boolean isDefault;
    Instant createdAt;
}
