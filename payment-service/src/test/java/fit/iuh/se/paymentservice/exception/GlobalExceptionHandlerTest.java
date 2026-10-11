package fit.iuh.se.paymentservice.exception;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.math.BigDecimal;
import java.util.Map;

import static org.hamcrest.Matchers.containsString;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** Lỗi phía client ở tầng HTTP phải là 4xx kèm thông điệp, không rơi xuống 500. */
class GlobalExceptionHandlerTest {
    private MockMvc mvc;

    @RestController
    static class ProbeController {
        @GetMapping("/probe/release")
        String release(@RequestParam BigDecimal amount, @RequestParam String userId) {
            return "ok";
        }

        @PostMapping("/probe/body")
        String body(@RequestBody Map<String, Object> body) {
            return "ok";
        }

        @GetMapping("/probe/conflict")
        String conflict() {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "PREPAID_HOLD_IDENTITY_CONFLICT");
        }

        @GetMapping("/probe/boom")
        String boom() {
            throw new NullPointerException("internal detail");
        }
    }

    @BeforeEach
    void setUp() {
        mvc = MockMvcBuilders.standaloneSetup(new ProbeController())
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void missingRequestParameterIsABadRequest() throws Exception {
        mvc.perform(get("/probe/release").param("amount", "1000"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value(400))
                .andExpect(jsonPath("$.message", containsString("userId")));
    }

    @Test
    void wronglyTypedParameterIsABadRequest() throws Exception {
        mvc.perform(get("/probe/release").param("amount", "abc").param("userId", "u"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message", containsString("amount")));
    }

    @Test
    void malformedJsonBodyIsABadRequest() throws Exception {
        mvc.perform(post("/probe/body").contentType(MediaType.APPLICATION_JSON).content("{\"reason\":"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message", containsString("JSON")));
    }

    @Test
    void responseStatusExceptionKeepsItsStatus() throws Exception {
        mvc.perform(get("/probe/conflict"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.message").value("PREPAID_HOLD_IDENTITY_CONFLICT"));
    }

    @Test
    void wrongHttpMethodIsNotAServerError() throws Exception {
        mvc.perform(post("/probe/release"))
                .andExpect(status().isMethodNotAllowed());
    }

    @Test
    void unexpectedErrorsStay500WithoutInternalDetail() throws Exception {
        mvc.perform(get("/probe/boom"))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.message").value("Có lỗi xảy ra, vui lòng thử lại."));
    }
}
