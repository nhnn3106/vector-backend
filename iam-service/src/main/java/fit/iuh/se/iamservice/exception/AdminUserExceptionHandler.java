package fit.iuh.se.iamservice.exception;

import fit.iuh.se.iamservice.controller.AdminUserController;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.server.ResponseStatusException;

/**
 * Trả lỗi nghiệp vụ của trang quản lý tài khoản (thiếu lý do khoá, tự khoá mình,
 * khoá SUPER_ADMIN, ...) dạng {status, message} để web admin hiện toast.
 */
@RestControllerAdvice(assignableTypes = AdminUserController.class)
public class AdminUserExceptionHandler {

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<AuthResponse> handleStatus(ResponseStatusException exception) {
        int status = exception.getStatusCode().value();
        return ResponseEntity.status(status)
                .body(AuthResponse.builder().status(status).message(exception.getReason()).build());
    }

    /** Bộ lọc sai giá trị (vd role=ABC, id không phải UUID). */
    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    public ResponseEntity<AuthResponse> handleBadParameter(MethodArgumentTypeMismatchException exception) {
        return ResponseEntity.badRequest()
                .body(AuthResponse.builder().status(400)
                        .message("Tham số không hợp lệ: " + exception.getName()).build());
    }
}
