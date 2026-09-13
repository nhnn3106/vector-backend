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
    // Sepay gui chuoi "in"/"out", khong phai so nguyen 1/2 nhu tuong tuong
    // truoc day - webhook test that tu dashboard Sepay moi lo ra loi nay.
    private String transferType;
    private int accumulated;
}
