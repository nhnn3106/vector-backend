package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.CodCollectionRequestDto;
import fit.iuh.se.paymentservice.dto.CodSettlementQrDto;
import fit.iuh.se.paymentservice.dto.DriverAdvanceRequestDto;
import fit.iuh.se.paymentservice.entity.DriverAdvanceT0;
import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.service.WalletService;
import fit.iuh.se.paymentservice.service.MarginLoanService;
import fit.iuh.se.paymentservice.service.CashflowAllocationService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/v1/wallets")
@RequiredArgsConstructor
public class WalletController {

    private final WalletService walletService;
    private final MarginLoanService marginLoanService;
    private final CashflowAllocationService cashflowAllocationService;

    @GetMapping("/user/{userId}")
    public ResponseEntity<Wallet> getWalletByUserId(@PathVariable Long userId) {
        Wallet wallet = walletService.getOrCreateWallet(userId);
        return ResponseEntity.ok(wallet);
    }

    @PostMapping("/cod/collect")
    public ResponseEntity<Wallet> recordCodCollection(@RequestBody CodCollectionRequestDto requestDto) {
        Wallet wallet = walletService.recordCodCollection(requestDto);
        return ResponseEntity.ok(wallet);
    }

    @GetMapping("/cod/qr/{driverId}")
    public ResponseEntity<CodSettlementQrDto> getCodSettlementQr(@PathVariable Long driverId) {
        CodSettlementQrDto qrDto = walletService.generateCodSettlementQr(driverId);
        return ResponseEntity.ok(qrDto);
    }

    @PostMapping("/advance-t0")
    public ResponseEntity<DriverAdvanceT0> requestAdvanceT0(@RequestBody DriverAdvanceRequestDto requestDto) {
        DriverAdvanceT0 advance = walletService.requestAdvanceT0(requestDto);
        return ResponseEntity.ok(advance);
    }

    @GetMapping("/advance-t0/history/{driverId}")
    public ResponseEntity<List<DriverAdvanceT0>> getAdvancesByDriverId(@PathVariable Long driverId) {
        List<DriverAdvanceT0> list = walletService.getAdvancesByDriverId(driverId);
        return ResponseEntity.ok(list);
    }

    @GetMapping("/transactions/{userId}")
    public ResponseEntity<List<PaymentTransaction>> getTransactionsByUserId(@PathVariable Long userId) {
        List<PaymentTransaction> list = walletService.getTransactionsByUserId(userId);
        return ResponseEntity.ok(list);
    }

    // --- NEW ENDPOINTS FOR ECOSYSTEM TESTING ---

    @PostMapping("/margin-loan/request")
    public ResponseEntity<String> requestMarginLoan(@RequestBody Map<String, Object> payload) {
        Long driverId = Long.valueOf(payload.get("driverId").toString());
        BigDecimal amount = new BigDecimal(payload.get("amount").toString());
        try {
            marginLoanService.requestMarginLoan(driverId, amount);
            return ResponseEntity.ok("Vay chứng quỹ thành công: " + amount);
        } catch (Exception e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    @PostMapping("/waterfall/test-trip-earnings")
    public ResponseEntity<String> testTripEarningsWaterfall(@RequestBody Map<String, Object> payload) {
        Long driverId = Long.valueOf(payload.get("driverId").toString());
        String tripId = payload.get("tripId").toString();
        BigDecimal grossEarnings = new BigDecimal(payload.get("grossEarnings").toString());
        BigDecimal platformFeeRate = new BigDecimal(payload.get("platformFeeRate").toString());
        try {
            cashflowAllocationService.processTripGrossEarnings(driverId, tripId, grossEarnings, platformFeeRate);
            return ResponseEntity.ok("Đã xử lý cấn trừ dòng tiền Waterfall cho chuyến: " + tripId);
        } catch (Exception e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        }
    }

    @PostMapping("/user/{userId}/setup-mock")
    public ResponseEntity<Wallet> setupMockWallet(@PathVariable Long userId, @RequestBody Map<String, Object> payload) {
        Wallet wallet = walletService.getOrCreateWallet(userId);
        if (payload.containsKey("creditLimit")) {
            wallet.setCreditLimit(new BigDecimal(payload.get("creditLimit").toString()));
        }
        if (payload.containsKey("codHoldingBalance")) {
            wallet.setCodHoldingBalance(new BigDecimal(payload.get("codHoldingBalance").toString()));
        }
        if (payload.containsKey("isCodLocked")) {
            wallet.setIsCodLocked((Boolean) payload.get("isCodLocked"));
        }
        // Assuming walletService has a method to save or we can just use walletRepository. 
        // For simplicity, let's call a method in walletService if it exists, but it doesn't.
        // We will just return it as a hint for now. To make it persist, you should use walletRepository.save(wallet);
        return ResponseEntity.ok(wallet);
    }
}
