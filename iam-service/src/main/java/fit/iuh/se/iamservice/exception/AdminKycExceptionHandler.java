package fit.iuh.se.iamservice.exception;

import fit.iuh.se.iamservice.controller.AdminKycController;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.server.ResponseStatusException;

/** Trả lý do lỗi duyệt KYC (vd. thiếu lý do từ chối) về cho web admin hiển thị. */
@RestControllerAdvice(assignableTypes = AdminKycController.class)
public class AdminKycExceptionHandler {

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<AuthResponse> handleStatus(ResponseStatusException exception) {
        int status = exception.getStatusCode().value();
        return ResponseEntity.status(status)
                .body(AuthResponse.builder().status(status).message(exception.getReason()).build());
    }
}
