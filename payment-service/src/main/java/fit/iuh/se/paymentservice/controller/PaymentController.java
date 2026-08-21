package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.PaymentRequestDto;
import fit.iuh.se.paymentservice.service.PaymentService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/payments")
@RequiredArgsConstructor
public class PaymentController {

    private final PaymentService paymentService;

    @PostMapping("/order")
    public ResponseEntity<String> processOrderPayment(@RequestBody PaymentRequestDto requestDto) {
        boolean success = paymentService.processOrderPayment(requestDto);
        if (success) {
            return ResponseEntity.ok("Payment processed successfully");
        } else {
            return ResponseEntity.badRequest().body("Insufficient balance or error processing payment");
        }
    }
}
