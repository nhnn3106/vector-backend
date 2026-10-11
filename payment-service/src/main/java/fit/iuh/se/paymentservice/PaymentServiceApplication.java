package fit.iuh.se.paymentservice;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

@SpringBootApplication
public class PaymentServiceApplication {

	public static void main(String[] args) {
		// Mọi LocalDateTime trong service (giao dịch, lệnh rút, ký quỹ...) là giờ UTC
		// và API trả kèm hậu tố Z (xem UtcTimestamps). Cố định múi giờ JVM để chạy
		// ngoài docker trên máy đặt giờ VN cũng không lệch 7 tiếng.
		java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("UTC"));
		SpringApplication.run(PaymentServiceApplication.class, args);
	}

}
