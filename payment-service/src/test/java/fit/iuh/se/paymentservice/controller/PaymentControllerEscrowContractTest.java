package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.DriverEscrowHoldBatchDto;
import fit.iuh.se.paymentservice.service.*;
import org.junit.jupiter.api.Test;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;

import java.math.BigDecimal;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class PaymentControllerEscrowContractTest {
    private static final String OP = "00000000-0000-4000-8000-000000000001";
    private static final String KEY = "ESCROW-HOLD:manifest:order";
    private final WalletService wallet = mock(WalletService.class);
    private final PaymentController controller = new PaymentController(mock(PaymentService.class), wallet,
            mock(OrderCodContractClient.class), mock(CodSettlementService.class));
    private static Authentication authentication(String role) {
        return new UsernamePasswordAuthenticationToken("caller", null, List.of(new SimpleGrantedAuthority("ROLE_" + role)));
    }
    private DriverEscrowHoldBatchDto request() {
        return DriverEscrowHoldBatchDto.builder().driverId("driver").operationId(OP)
                .holds(List.of(DriverEscrowHoldBatchDto.Hold.builder().orderId("order").holdKey(KEY)
                        .amount(new BigDecimal("200.00")).reservationId(7L).build())).build();
    }

    @Test
    void onlyInternalCallersCanHoldOrCompensate() {
        for (String role : List.of("DRIVER", "BUSINESS", "DISPATCHER", "SUPER_ADMIN")) {
            assertThrows(AccessDeniedException.class, () -> controller.holdDriverEscrowBatch(request(), authentication(role)));
            assertThrows(AccessDeniedException.class, () -> controller.releaseDriverEscrowHolds(request(), authentication(role)));
        }
        assertThrows(AccessDeniedException.class, () -> controller.releaseDriverEscrowHolds(request(), null));
        verifyNoInteractions(wallet);
    }

    @Test
    void holdResponseContainsOwnerAwareReceiptAndReleasePreservesExactIdentity() {
        var receipt = new DriverEscrowLedger.BatchReceipt(OP, List.of(new DriverEscrowLedger.Reservation(KEY, 7L, OP)));
        when(wallet.holdDriverEscrowBatch(eq("driver"), eq(OP), anyList())).thenReturn(receipt);
        var response = controller.holdDriverEscrowBatch(request(), authentication("INTERNAL"));
        assertEquals(200, response.getStatusCode().value()); assertEquals(receipt, response.getBody());
        controller.releaseDriverEscrowHolds(request(), authentication("INTERNAL"));
        verify(wallet).releaseDriverEscrowHolds("driver", OP, List.of(new DriverEscrowLedger.ReleaseRequest(KEY, 7L)));
    }

    @Test
    void missingOperationAndReservationConflictAreExplicitErrors() {
        var payload = request(); payload.setOperationId(null);
        doThrow(new IllegalArgumentException("operationId is required")).when(wallet)
                .releaseDriverEscrowHolds(eq("driver"), isNull(), anyList());
        assertEquals(400, controller.releaseDriverEscrowHolds(payload, authentication("INTERNAL")).getStatusCode().value());
        doThrow(new IllegalStateException("Reservation identity mismatch")).when(wallet)
                .releaseDriverEscrowHolds(eq("driver"), eq(OP), anyList());
        assertEquals(409, controller.releaseDriverEscrowHolds(request(), authentication("INTERNAL")).getStatusCode().value());
    }

    @Test
    void malformedHoldsAndPaymentFailureDoNotReturnSuccess() {
        var payload = request(); payload.setHolds(java.util.Arrays.asList((DriverEscrowHoldBatchDto.Hold) null));
        assertEquals(400, controller.holdDriverEscrowBatch(payload, authentication("INTERNAL")).getStatusCode().value());
        assertEquals(400, controller.releaseDriverEscrowHolds(payload, authentication("INTERNAL")).getStatusCode().value());
        when(wallet.holdDriverEscrowBatch(eq("driver"), eq(OP), anyList())).thenThrow(new IllegalStateException("Insufficient balance"));
        assertEquals(409, controller.holdDriverEscrowBatch(request(), authentication("INTERNAL")).getStatusCode().value());
    }
}
