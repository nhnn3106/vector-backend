package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.CodCollectionContractDto;
import fit.iuh.se.paymentservice.security.WalletAccessGuard;
import fit.iuh.se.paymentservice.service.CashflowAllocationService;
import fit.iuh.se.paymentservice.service.CodSettlementService;
import fit.iuh.se.paymentservice.service.MarginLoanService;
import fit.iuh.se.paymentservice.service.OrderCodContractClient;
import fit.iuh.se.paymentservice.service.PaymentReviewService;
import fit.iuh.se.paymentservice.service.WalletService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.math.BigDecimal;
import java.time.LocalDateTime;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Drives the real GET /delivery-collection/qr through the real WalletService,
 * mocking only Order's authoritative contract, with the exact parameters the
 * driver app sends from a manifest stop.
 */
@ExtendWith(MockitoExtension.class)
class WalletControllerDeliveryQrTest {
    @Mock private OrderCodContractClient orderCodContractClient;
    @Mock private CodSettlementService codSettlementService;
    @Mock private WalletAccessGuard walletAccessGuard;
    @Mock private MarginLoanService marginLoanService;
    @Mock private CashflowAllocationService cashflowAllocationService;
    @Mock private PaymentReviewService paymentReviewService;

    private MockMvc mvc;
    private CodCollectionContractDto contract;

    @BeforeEach
    void setUp() {
        WalletService walletService = new WalletService(null, null, null, null, null, null, null,
                cashflowAllocationService, codSettlementService);
        ReflectionTestUtils.setField(walletService, "companyBankId", "970422");
        ReflectionTestUtils.setField(walletService, "companyBankName", "MB");
        ReflectionTestUtils.setField(walletService, "companyAccountNo", "123");
        ReflectionTestUtils.setField(walletService, "companyAccountName", "VECTOR");
        WalletController controller = new WalletController(walletService, marginLoanService,
                cashflowAllocationService, walletAccessGuard, orderCodContractClient, paymentReviewService);
        mvc = MockMvcBuilders.standaloneSetup(controller).build();

        contract = new CodCollectionContractDto();
        contract.setOrderId("order-1");
        contract.setOrderCode("ORD-284197-D96D");
        contract.setFleetDriverId("fleet-driver-1");
        contract.setDriverUserId("driver-user-1");
        contract.setBusinessUserId("biz-1");
        contract.setDeclaredValue(new BigDecimal("500000"));
        contract.setPaymentMethod("COD");
        contract.setCollectionEligible(true);
        when(orderCodContractClient.get("order-1", "fleet-driver-1")).thenReturn(contract);
    }

    @Test
    void driverAppRequestWithUnitCodeStillReturnsQr() throws Exception {
        when(codSettlementService.prepareQr(contract))
                .thenReturn(new CodSettlementService.QrIntent("ABC123DEF456", LocalDateTime.now().plusHours(24)));

        mvc.perform(get("/api/v1/wallets/delivery-collection/qr")
                        .param("orderId", "order-1")
                        .param("orderCode", "ORD-284197-D96D-P001") // manifest stop = unit code
                        .param("driverId", "fleet-driver-1")
                        .param("businessUserId", "someone-else")
                        .param("declaredValue", "1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.transferContent").value("VEC GIAO ABC123DEF456"))
                .andExpect(jsonPath("$.amount").value(500000))
                .andExpect(jsonPath("$.orderCode").value("ORD-284197-D96D"));

        verify(walletAccessGuard).assertCanAccessWallet("driver-user-1");
    }

    @Test
    void appWithoutOptionalClientFieldsAlsoWorks() throws Exception {
        when(codSettlementService.prepareQr(any()))
                .thenReturn(new CodSettlementService.QrIntent("ZZZ999AAA111", LocalDateTime.now().plusHours(24)));

        mvc.perform(get("/api/v1/wallets/delivery-collection/qr")
                        .param("orderId", "order-1")
                        .param("driverId", "fleet-driver-1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.amount").value(500000));
    }
}
