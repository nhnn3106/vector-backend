package fit.iuh.se.iamservice.dto.request;

import jakarta.validation.constraints.NotBlank;
import lombok.Getter;
import lombok.Setter;

/** Firebase ID token lay sau khi nguoi dung nhap dung ma SMS bang Firebase Phone Auth. */
@Getter
@Setter
public class FirebasePhoneTokenRequest {

    @NotBlank(message = "Thiếu mã xác minh số điện thoại")
    private String firebaseIdToken;
}
