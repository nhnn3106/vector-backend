package fit.iuh.se.orderservice.dto.response;

import lombok.*;

/**
 * Link theo dõi để doanh nghiệp tự gửi cho người nhận. Chỉ trả đường dẫn tương
 * đối — web ghép với origin của chính nó, nên backend không cần biết domain web.
 */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class TrackingLinkResponse {
    private String orderCode;
    private String token;
    /** "/track/{token}" */
    private String path;
}
