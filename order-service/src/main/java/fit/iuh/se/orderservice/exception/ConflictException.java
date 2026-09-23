package fit.iuh.se.orderservice.exception;

/** Yêu cầu hợp lệ nhưng xung đột với trạng thái hiện tại (vd. đã hết hạn sửa đánh giá) — 409. */
public class ConflictException extends RuntimeException {
    public ConflictException(String message) {
        super(message);
    }
}
