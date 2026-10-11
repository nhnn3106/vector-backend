package fit.iuh.se.paymentservice;

import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;

@SpringBootTest(properties = {
        "spring.rabbitmq.listener.simple.auto-startup=false", "spring.rabbitmq.listener.direct.auto-startup=false",
        "sepay.webhook.api-key=test", "app.jwt.secret=01234567890123456789012345678901",
        "app.internal-api-key=test", "app.company-account.bank-id=TEST", "app.company-account.bank-name=TEST",
        "app.company-account.number=0", "app.company-account.holder=Test"})
@org.testcontainers.junit.jupiter.Testcontainers
class PaymentServiceApplicationTests {

    @org.testcontainers.junit.jupiter.Container
    static final org.testcontainers.containers.PostgreSQLContainer<?> POSTGRES =
            new org.testcontainers.containers.PostgreSQLContainer<>("postgres:16-alpine");

    @org.springframework.test.context.DynamicPropertySource
    static void database(org.springframework.test.context.DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
    }

	@Test
	void contextLoads() {
	}

}
