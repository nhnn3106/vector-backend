package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.CodCollectionRequestDto;
import fit.iuh.se.paymentservice.dto.CodSettlementQrDto;
import fit.iuh.se.paymentservice.dto.DriverAdvanceRequestDto;
import fit.iuh.se.paymentservice.entity.DriverAdvanceT0;
import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.service.WalletService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@RestController
@RequestMapping("/api/v1/wallets")
@RequiredArgsConstructor
public class WalletController {

    private final WalletService walletService;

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
}
