package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.PaymentRequestDto;
import fit.iuh.se.paymentservice.service.CodSettlementService;
import fit.iuh.se.paymentservice.service.OrderCodContractClient;
import fit.iuh.se.paymentservice.service.PaymentService;
import fit.iuh.se.paymentservice.service.WalletService;
import org.junit.jupiter.api.Test;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;

import java.math.BigDecimal;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

/**
 * /payments/order, /hold, /release nhận userId từ tham số nên chỉ dịch vụ nội
 * bộ được gọi — trước đây chỉ cần đăng nhập là trừ/giữ/nhả được ví bất kỳ.
 */
class PaymentControllerInternalAccessTest {

    private final PaymentService paymentService = mock(PaymentService.class);
    private final WalletService walletService = mock(WalletService.class);
    private final PaymentController controller = new PaymentController(
            paymentService, walletService, mock(OrderCodContractClient.class), mock(CodSettlementService.class));

    private static Authentication user(String role) {
        return new UsernamePasswordAuthenticationToken(
                "business-1", null, List.of(new SimpleGrantedAuthority("ROLE_" + role)));
    }

    private static final Authentication INTERNAL = user("INTERNAL");

    @Test
    void businessCannotRefundHeldFundsItself() {
        assertThrows(AccessDeniedException.class, () -> controller.releaseFunds(
                "business-1", new BigDecimal("30000"), "REFUND", "order-1", "ORD-1", user("BUSINESS")));
        verify(walletService, never()).releaseFunds(anyString(), any(), anyString(), any(), any());
    }

    @Test
    void endUsersCannotHoldOrChargeWallets() {
        for (String role : List.of("BUSINESS", "DRIVER", "DISPATCHER", "SUPER_ADMIN")) {
            assertThrows(AccessDeniedException.class, () -> controller.holdFunds(
                    "victim", new BigDecimal("1000000"), null, null, user(role)));
            assertThrows(AccessDeniedException.class, () -> controller.processOrderPayment(
                    new PaymentRequestDto(), user(role)));
        }
        assertThrows(AccessDeniedException.class, () -> controller.holdFunds(
                "victim", BigDecimal.ONE, null, null, null));
        verify(walletService, never()).holdFunds(anyString(), any(), any(), any());
        verify(paymentService, never()).processOrderPayment(any());
    }

    @Test
    void orderServiceWithInternalKeyIsServed() {
        controller.releaseFunds("business-1", new BigDecimal("30000"), "SETTLE", "order-1", "ORD-1", INTERNAL);
        verify(walletService).releaseFunds("business-1", new BigDecimal("30000"), "SETTLE", "order-1", "ORD-1");

        controller.holdFunds("business-1", new BigDecimal("30000"), "order-1", "ORD-1", INTERNAL);
        verify(walletService).holdFunds("business-1", new BigDecimal("30000"), "order-1", "ORD-1");
    }
}
