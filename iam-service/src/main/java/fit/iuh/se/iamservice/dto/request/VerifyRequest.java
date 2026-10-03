package fit.iuh.se.iamservice.dto.request;

import fit.iuh.se.iamservice.model.VerifyStatus;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class VerifyRequest {
    private VerifyStatus status;
    private String rejectReason;
    /** Bắt buộc khi duyệt tài xế có xe khai là xe lạnh: true = xác nhận, false = từ chối năng lực lạnh. */
    private Boolean refrigerationApproved;
    private String refrigerationRejectReason;
}
