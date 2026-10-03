package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.CodCollectionContractDto;
import fit.iuh.se.paymentservice.dto.DeliveryCollectionQrDto;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.test.util.ReflectionTestUtils;

import java.math.BigDecimal;
import java.time.LocalDateTime;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class WalletServiceDeliveryQrTest {
    @Mock private CodSettlementService codSettlementService;
    @InjectMocks private WalletService walletService;

    @Test
    void buildsQrFromAuthoritativeContractEvenWhenStopCarriesShipmentUnitCode() {
        ReflectionTestUtils.setField(walletService, "companyBankId", "970422");
        ReflectionTestUtils.setField(walletService, "companyBankName", "MB");
        ReflectionTestUtils.setField(walletService, "companyAccountNo", "123");
        ReflectionTestUtils.setField(walletService, "companyAccountName", "VECTOR");

        CodCollectionContractDto contract = new CodCollectionContractDto();
        contract.setOrderId("order-1");
        contract.setOrderCode("ORD-284197-D96D");
        contract.setBusinessUserId("biz-1");
        contract.setDeclaredValue(new BigDecimal("500000"));
        contract.setPaymentMethod("COD");
        contract.setCollectionEligible(true);
        when(codSettlementService.prepareQr(contract))
                .thenReturn(new CodSettlementService.QrIntent("ABC123DEF456", LocalDateTime.now().plusHours(1)));

        // Driver app sends the manifest stop's unit code and per-stop values.
        DeliveryCollectionQrDto qr = walletService.generateDeliveryCollectionQr(contract);

        assertEquals("VEC GIAO ABC123DEF456", qr.getTransferContent());
        assertEquals(new BigDecimal("500000"), qr.getAmount());
        assertEquals("ORD-284197-D96D", qr.getOrderCode());
    }

    @Test
    void zeroDeclaredValueContractChargesShippingFeeOnQr() {
        ReflectionTestUtils.setField(walletService, "companyBankId", "970422");
        ReflectionTestUtils.setField(walletService, "companyAccountNo", "123");
        ReflectionTestUtils.setField(walletService, "companyAccountName", "VECTOR");
        CodCollectionContractDto contract = new CodCollectionContractDto();
        contract.setOrderId("order-2");
        contract.setOrderCode("ORD-2");
        contract.setDeclaredValue(BigDecimal.ZERO);
        contract.setCollectionKind(CodCollectionContractDto.KIND_SHIPPING_FEE);
        contract.setShippingFee(new BigDecimal("17500"));
        contract.setPaymentMethod("COD");
        contract.setCollectionEligible(true);
        when(codSettlementService.prepareQr(contract))
                .thenReturn(new CodSettlementService.QrIntent("FEE123", LocalDateTime.now().plusHours(1)));

        DeliveryCollectionQrDto qr = walletService.generateDeliveryCollectionQr(contract);

        assertEquals(new BigDecimal("17500"), qr.getAmount());
    }
}
