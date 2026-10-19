package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.CodCollectionContractDto;
import fit.iuh.se.paymentservice.service.CodSettlementService;
import fit.iuh.se.paymentservice.service.OrderCodContractClient;
import fit.iuh.se.paymentservice.service.PaymentService;
import fit.iuh.se.paymentservice.service.WalletService;
import org.junit.jupiter.api.Test;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;

import java.math.BigDecimal;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Nhả ký quỹ tài xế gặp sự cố đã bàn giao kiện, kể cả khi đơn COD đang hoàn hàng. */
class PaymentControllerHandoffRefundTest {
    private final OrderCodContractClient contracts = mock(OrderCodContractClient.class);
    private final CodSettlementService cod = mock(CodSettlementService.class);
    private final PaymentController controller = new PaymentController(mock(PaymentService.class),
            mock(WalletService.class), contracts, cod);

    private static Authentication internal() {
        return new UsernamePasswordAuthenticationToken("order-service", null,
                List.of(new SimpleGrantedAuthority("ROLE_INTERNAL")));
    }

    private CodCollectionContractDto returningCodContract(boolean handoffRelease) {
        CodCollectionContractDto contract = new CodCollectionContractDto();
        contract.setOrderId("order");
        contract.setFleetDriverId("driver-a");
        contract.setDriverUserId("user-a");
        contract.setPaymentMethod("COD");
        contract.setOrderStatus("RETURNING");
        contract.setDeclaredValue(new BigDecimal("300000"));
        contract.setHandoffRelease(handoffRelease);
        when(contracts.get("order", "driver-a", null)).thenReturn(contract);
        return contract;
    }

    @Test
    void releasesTheCrashedDriversCodEscrowWhileTheOrderIsBeingReturned() {
        CodCollectionContractDto contract = returningCodContract(true);

        controller.refundDriverEscrow("driver-a", "order", "ORD-1", "COD", new BigDecimal("300000"), null, internal());

        verify(cod).cancel(contract);
    }

    @Test
    void aPartialCancellationOnlyReleasesTheCancelledUnitsAndKeepsTheCodSettlement() {
        CodCollectionContractDto contract = new CodCollectionContractDto();
        contract.setOrderId("order");
        contract.setFleetDriverId("driver-a");
        contract.setDriverUserId("user-a");
        contract.setPaymentMethod("COD");
        contract.setOrderStatus("PARTIALLY_DELIVERED");
        contract.setDeclaredValue(new BigDecimal("200000"));
        contract.setPartialRelease(true);
        when(contracts.get("order", "driver-a", List.of("unit-2"))).thenReturn(contract);

        controller.refundDriverEscrow("driver-a", "order", "ORD-1", "COD", new BigDecimal("200000"),
                List.of("unit-2"), internal());

        verify(cod).releaseEscrowForUnits(contract);
        verify(cod, never()).cancel(any());
    }

    @Test
    void aRegularContractStillCannotBeRefundedMidReturn() {
        returningCodContract(false);

        assertThrows(IllegalStateException.class, () ->
                controller.refundDriverEscrow("driver-a", "order", "ORD-1", "COD", new BigDecimal("300000"), null, internal()));
        verify(cod, never()).cancel(any());
    }
}
