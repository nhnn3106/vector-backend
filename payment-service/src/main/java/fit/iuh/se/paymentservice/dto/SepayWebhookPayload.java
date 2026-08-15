package fit.iuh.se.paymentservice.dto;

import lombok.Data;

@Data
public class SepayWebhookPayload {
    private String id;
    private String gateway;
    private String transactionDate;
    private String accountNumber;
    private String subAccount;
    private int transferAmount;
    private String content;
    private int transferType; // 1: In, 2: Out
    private int accumulated;
}
