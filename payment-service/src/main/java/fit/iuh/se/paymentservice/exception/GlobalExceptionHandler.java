package fit.iuh.se.paymentservice.exception;

import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.util.StringUtils;
import org.springframework.validation.FieldError;
import org.springframework.web.ErrorResponse;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.MissingRequestHeaderException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.server.ResponseStatusException;

import java.util.Map;
import java.util.stream.Collectors;

/**
 * Biến lỗi nghiệp vụ thành mã HTTP và thông điệp tiếng Việt đọc được.
 *
 * Trước đây mọi lỗi ví đều rơi xuống 500 kèm stack trace, nên phía app chỉ hiện
 * được "Lỗi khi ứng tiền" thay vì nói rõ số dư thiếu bao nhiêu hay COD còn nợ.
 */
@RestControllerAdvice
@Slf4j
public class GlobalExceptionHandler {

    /** Dữ liệu người dùng gửi lên sai. */
    @ExceptionHandler(IllegalArgumentException.class)
    public ResponseEntity<Map<String, Object>> handleBadRequest(IllegalArgumentException ex) {
        return body(HttpStatus.BAD_REQUEST, ex.getMessage());
    }

    /** Trạng thái hiện tại không cho phép thao tác: hết số dư, còn nợ COD, trùng lệnh. */
    @ExceptionHandler(IllegalStateException.class)
    public ResponseEntity<Map<String, Object>> handleConflict(IllegalStateException ex) {
        return body(HttpStatus.CONFLICT, ex.getMessage());
    }

    @ExceptionHandler(AccessDeniedException.class)
    public ResponseEntity<Map<String, Object>> handleForbidden(AccessDeniedException ex) {
        return body(HttpStatus.FORBIDDEN, ex.getMessage());
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<Map<String, Object>> handleValidation(MethodArgumentNotValidException ex) {
        String message = ex.getBindingResult().getFieldErrors().stream()
                .map(FieldError::getDefaultMessage)
                .collect(Collectors.joining("; "));
        return body(HttpStatus.BAD_REQUEST, message.isBlank() ? "Dữ liệu không hợp lệ." : message);
    }

    // Lỗi phía client ở tầng HTTP (thiếu tham số, sai kiểu, body hỏng) trước đây
    // rơi xuống handleUnexpected và thành 500 "Có lỗi xảy ra" — client tưởng
    // server hỏng và thử lại mãi, trong khi chỉ cần sửa yêu cầu.

    @ExceptionHandler(MissingServletRequestParameterException.class)
    public ResponseEntity<Map<String, Object>> handleMissingParameter(MissingServletRequestParameterException ex) {
        return body(HttpStatus.BAD_REQUEST, "Thiếu tham số bắt buộc '" + ex.getParameterName() + "'.");
    }

    @ExceptionHandler(MissingRequestHeaderException.class)
    public ResponseEntity<Map<String, Object>> handleMissingHeader(MissingRequestHeaderException ex) {
        return body(HttpStatus.BAD_REQUEST, "Thiếu header bắt buộc '" + ex.getHeaderName() + "'.");
    }

    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    public ResponseEntity<Map<String, Object>> handleTypeMismatch(MethodArgumentTypeMismatchException ex) {
        String expected = ex.getRequiredType() != null ? ex.getRequiredType().getSimpleName() : "đúng kiểu";
        return body(HttpStatus.BAD_REQUEST,
                "Giá trị '" + ex.getValue() + "' của '" + ex.getName() + "' không hợp lệ (cần " + expected + ").");
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<Map<String, Object>> handleUnreadableBody(HttpMessageNotReadableException ex) {
        return body(HttpStatus.BAD_REQUEST,
                "Nội dung yêu cầu không đọc được: thiếu body, JSON hỏng hoặc sai kiểu dữ liệu.");
    }

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<Map<String, Object>> handleResponseStatus(ResponseStatusException ex) {
        return body(ex.getStatusCode(), ex.getReason());
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<Map<String, Object>> handleUnexpected(Exception ex) {
        // Lỗi chuẩn của Spring MVC đã mang sẵn mã HTTP (404 sai đường dẫn, 405 sai
        // method, 415 sai Content-Type...) — giữ mã đó thay vì biến thành 500.
        if (ex instanceof ErrorResponse errorResponse && !errorResponse.getStatusCode().is5xxServerError()) {
            return body(errorResponse.getStatusCode(), errorResponse.getBody().getDetail());
        }
        // Chi tiết chỉ ghi vào log; phản hồi ra ngoài không lộ cấu trúc nội bộ.
        log.error("Lỗi không lường trước trong payment-service", ex);
        return body(HttpStatus.INTERNAL_SERVER_ERROR, "Có lỗi xảy ra, vui lòng thử lại.");
    }

    private ResponseEntity<Map<String, Object>> body(HttpStatusCode status, String message) {
        String fallback = status instanceof HttpStatus known ? known.getReasonPhrase() : "HTTP " + status.value();
        return ResponseEntity.status(status).body(Map.of(
                "status", status.value(),
                "message", StringUtils.hasText(message) ? message : fallback));
    }
}
