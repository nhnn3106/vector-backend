package fit.iuh.se.orderservice.dto.request;

import jakarta.validation.ConstraintViolation;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import jakarta.validation.ValidatorFactory;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class CreateOrderContactRequestTest {

    private static Validator validator;

    @BeforeAll
    static void setUp() {
        try (ValidatorFactory factory = Validation.buildDefaultValidatorFactory()) {
            validator = factory.getValidator();
        }
    }

    private CreateOrderContactRequest buildRequest(Double lat, Double lng) {
        CreateOrderContactRequest request = new CreateOrderContactRequest();
        request.setSenderAddress("A");
        request.setSenderPhone("0123456789");
        request.setSenderName("A");
        request.setReceiverAddress("B");
        request.setReceiverPhone("0123456789");
        request.setReceiverName("B");
        request.setSenderLat(lat);
        request.setSenderLng(lng);
        request.setReceiverLat(lat);
        request.setReceiverLng(lng);
        return request;
    }

    @Test
    void testNormalCoordinates() {
        CreateOrderContactRequest req = buildRequest(10.8, 106.6);
        Set<ConstraintViolation<CreateOrderContactRequest>> violations = validator.validate(req);
        assertTrue(violations.isEmpty());
    }

    @Test
    void testZeroCoordinates() {
        CreateOrderContactRequest req = buildRequest(0.0, 106.6);
        Set<ConstraintViolation<CreateOrderContactRequest>> violations = validator.validate(req);
        assertTrue(violations.isEmpty());
    }

    @Test
    void testZeroZeroCoordinates() {
        CreateOrderContactRequest req = buildRequest(0.0, 0.0);
        Set<ConstraintViolation<CreateOrderContactRequest>> violations = validator.validate(req);
        assertTrue(violations.isEmpty());
    }

    @Test
    void testHalfPair() {
        CreateOrderContactRequest req = buildRequest(10.8, null);
        Set<ConstraintViolation<CreateOrderContactRequest>> violations = validator.validate(req);
        assertFalse(violations.isEmpty());
    }

    @Test
    void testBothAbsent() {
        CreateOrderContactRequest req = buildRequest(null, null);
        Set<ConstraintViolation<CreateOrderContactRequest>> violations = validator.validate(req);
        assertTrue(violations.isEmpty()); // Backward compatibility
    }

    @Test
    void testOutOfRange() {
        CreateOrderContactRequest req = buildRequest(91.0, 106.6);
        Set<ConstraintViolation<CreateOrderContactRequest>> violations = validator.validate(req);
        assertFalse(violations.isEmpty());
    }

    @Test
    void testInfinity() {
        CreateOrderContactRequest req = buildRequest(Double.POSITIVE_INFINITY, 106.6);
        Set<ConstraintViolation<CreateOrderContactRequest>> violations = validator.validate(req);
        assertFalse(violations.isEmpty());
    }

    @Test
    void testNaN() {
        CreateOrderContactRequest req = buildRequest(Double.NaN, 106.6);
        Set<ConstraintViolation<CreateOrderContactRequest>> violations = validator.validate(req);
        assertFalse(violations.isEmpty());
    }
}
