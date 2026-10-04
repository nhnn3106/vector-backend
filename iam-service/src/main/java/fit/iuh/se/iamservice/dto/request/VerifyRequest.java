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
}
