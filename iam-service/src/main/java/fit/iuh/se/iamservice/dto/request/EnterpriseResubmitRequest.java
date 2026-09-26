package fit.iuh.se.iamservice.dto.request;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import lombok.Getter;
import lombok.Setter;

/** Doanh nghiệp bị từ chối KYC nộp lại hồ sơ: giấy phép mới, sửa tên/MST nếu sai. */
@Getter
@Setter
public class EnterpriseResubmitRequest {

    @NotBlank(message = "Vui lòng tải lên giấy phép kinh doanh")
    @Size(max = 500, message = "Đường dẫn giấy phép quá dài")
    private String businessLicenseUrl;

    @Size(max = 255, message = "Tên pháp lý quá dài")
    private String companyLegalName;

    @Pattern(regexp = "^\\d{10}(-\\d{3})?$", message = "Mã số thuế gồm 10 số, có thể kèm -xxx cho chi nhánh")
    private String taxCode;
}
