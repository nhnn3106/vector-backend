package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.PrepaidHoldRequest;
import fit.iuh.se.paymentservice.dto.PrepaidHoldResponse;
import fit.iuh.se.paymentservice.entity.*;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.server.ResponseStatusException;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;

@Service
@Validated
@RequiredArgsConstructor
public class PrepaidHoldService {
    private final JdbcTemplate jdbc;
    private final WalletRepository wallets;
    private final PaymentTransactionRepository transactions;

    @Transactional
    public PrepaidHoldResponse hold(@Valid PrepaidHoldRequest request) {
        String fingerprint = fingerprint(request);
        // ON CONFLICT waits for a concurrent inserter's transaction. Both identity
        // constraints arbitrate before any wallet mutation is attempted.
        jdbc.update("""
                INSERT INTO prepaid_hold_operations
                    (operation_id, order_id, owner_user_id, order_code, amount, request_fingerprint)
                VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
                """, request.operationId(), request.orderId(), request.ownerUserId(), request.orderCode(),
                request.amount(), fingerprint);
        var rows = jdbc.queryForList("SELECT * FROM prepaid_hold_operations WHERE operation_id = ? FOR UPDATE",
                request.operationId());
        if (rows.isEmpty() || !fingerprint.equals(rows.getFirst().get("request_fingerprint"))) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "PREPAID_HOLD_IDENTITY_CONFLICT");
        }
        if (!"PENDING".equals(rows.getFirst().get("status"))) return result(request);

        // ownerUserId is the authenticated internal caller's authoritative IAM
        // owner snapshot, never a Fleet profile ID requiring a remote lookup.
        String owner = request.ownerUserId().toString();
        wallets.insertIfAbsent(owner);
        Wallet wallet = wallets.findByUserIdWithLock(owner).orElseThrow();
        if (wallet.getBalance().compareTo(request.amount()) < 0) {
            jdbc.update("""
                    UPDATE prepaid_hold_operations SET status = 'FAILED_TERMINAL',
                        failure_code = 'INSUFFICIENT_FUNDS', failure_message = 'Insufficient wallet balance',
                        completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
                    WHERE operation_id = ?
                    """, request.operationId());
            return result(request);
        }
        var before = wallet.getBalance();
        wallet.setBalance(before.subtract(request.amount()));
        wallet.setHoldBalance(wallet.getHoldBalance().add(request.amount()));
        wallets.saveAndFlush(wallet);
        PaymentTransaction transaction = transactions.saveAndFlush(PaymentTransaction.builder()
                .wallet(wallet).amount(request.amount()).balanceBefore(before).balanceAfter(wallet.getBalance())
                .orderId(request.orderId().toString()).referenceId(request.operationId().toString())
                .referenceType("PREPAID_ORDER_HOLD").referenceCode("PREPAID-HOLD:" + request.operationId())
                .transactionType(TransactionType.PAYMENT).status(TransactionStatus.PENDING)
                .description("Prepaid hold for " + request.orderCode()).build());
        jdbc.update("""
                UPDATE prepaid_hold_operations SET status = 'SUCCEEDED', transaction_id = ?,
                    completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE operation_id = ?
                """, transaction.getId(), request.operationId());
        return result(request);
    }

    private PrepaidHoldResponse result(PrepaidHoldRequest request) {
        return jdbc.queryForObject("SELECT * FROM prepaid_hold_operations WHERE operation_id = ?",
                (rs, row) -> new PrepaidHoldResponse(request.operationId(), request.orderId(), rs.getString("status"),
                        rs.getBigDecimal("amount"), rs.getObject("transaction_id", Long.class),
                        rs.getString("failure_code"), rs.getString("failure_message")), request.operationId());
    }

    private String fingerprint(PrepaidHoldRequest request) {
        String canonical = String.join("\n", "PREPAID_ORDER_HOLD", request.operationId().toString(),
                request.orderId().toString(), request.ownerUserId().toString(), request.orderCode(),
                request.amount().setScale(2).toPlainString());
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(canonical.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }
}
