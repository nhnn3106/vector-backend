package fit.iuh.se.orderservice;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.data.mongodb.config.EnableMongoAuditing;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableMongoAuditing
@EnableScheduling
public class OrderServiceApplication {

	public static void main(String[] args) {
		// Mọi LocalDateTime trong service (createdAt, deliveredAt, ETA đã hứa...) là
		// giờ UTC và API trả kèm hậu tố Z (xem UtcTimestamps). Cố định múi giờ JVM
		// để chạy ngoài docker trên máy đặt giờ VN cũng không lệch 7 tiếng.
		java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("UTC"));
		SpringApplication.run(OrderServiceApplication.class, args);
	}

}
