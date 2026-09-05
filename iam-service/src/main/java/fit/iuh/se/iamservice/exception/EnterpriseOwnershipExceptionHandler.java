package fit.iuh.se.iamservice.exception;

import fit.iuh.se.iamservice.controller.EnterpriseOwnershipController;
import fit.iuh.se.iamservice.dto.response.AuthResponse;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.DataAccessException;
import org.springframework.http.ResponseEntity;
import org.springframework.transaction.TransactionException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.server.ResponseStatusException;

@Slf4j
@RestControllerAdvice(assignableTypes = EnterpriseOwnershipController.class)
public class EnterpriseOwnershipExceptionHandler {
    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<AuthResponse> handleStatus(ResponseStatusException exception) {
        return error(exception.getStatusCode().value(), exception.getReason());
    }

    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    public ResponseEntity<AuthResponse> handleInvalidId(MethodArgumentTypeMismatchException exception) {
        return error(400, "Enterprise ID must be a valid UUID");
    }

    @ExceptionHandler({DataAccessException.class, TransactionException.class})
    public ResponseEntity<AuthResponse> handleUnavailable(RuntimeException exception) {
        log.error("Enterprise ownership lookup is unavailable", exception);
        return error(503, "Enterprise ownership lookup is temporarily unavailable");
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<AuthResponse> handleUnexpected(Exception exception) {
        log.error("Unexpected enterprise ownership lookup failure", exception);
        return error(500, "Enterprise ownership lookup failed");
    }

    private ResponseEntity<AuthResponse> error(int status, String message) {
        return ResponseEntity.status(status)
                .body(AuthResponse.builder().status(status).message(message).build());
    }
}
