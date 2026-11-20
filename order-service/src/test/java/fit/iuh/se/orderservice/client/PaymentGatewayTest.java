package fit.iuh.se.orderservice.client;

import com.sun.net.httpserver.HttpServer;
import fit.iuh.se.orderservice.config.HttpClients;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestTemplate;

import java.io.IOException;
import java.math.BigDecimal;
import java.net.InetSocketAddress;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class PaymentGatewayTest {

    private HttpServer server;
    private final List<String> requests = new CopyOnWriteArrayList<>();
    private volatile int status = 200;
    private volatile long delayMs = 0;
    private PaymentGateway gateway;

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            requests.add(exchange.getRequestMethod() + " " + exchange.getRequestURI());
            try {
                Thread.sleep(delayMs);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
            byte[] body = "{\"balance\":10}".getBytes();
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            try {
                if (status == 200) {
                    exchange.sendResponseHeaders(200, body.length);
                    exchange.getResponseBody().write(body);
                } else {
                    exchange.sendResponseHeaders(status, -1);
                }
            } catch (IOException ignored) {
                // client đã bỏ cuộc vì timeout
            }
            exchange.close();
        });
        server.start();
        RestTemplate restTemplate = new RestTemplate(
                HttpClients.requestFactory(Duration.ofSeconds(1), Duration.ofMillis(300)));
        gateway = new PaymentGateway(restTemplate, "http://127.0.0.1:" + server.getAddress().getPort(),
                ResilienceConfig.defaultCircuitBreakerRegistry(), ResilienceConfig.newRetryRegistry(2, Duration.ofMillis(1)));
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    @Test
    void releaseIsNotRetriedOnTimeout() {
        delayMs = 1000;
        assertThatThrownBy(() -> gateway.release("u1", new BigDecimal("100"), "SETTLE", UUID.randomUUID(), "ORD-1"))
                .isInstanceOf(ResourceAccessException.class);
        assertThat(requests).hasSize(1);
        assertThat(requests.get(0)).startsWith("POST /api/v1/payments/release?userId=u1&amount=100&action=SETTLE&orderId=");
    }

    @Test
    void moneyPostsAreNotRetriedOn503() {
        status = 503;
        UUID driver = UUID.randomUUID();
        UUID order = UUID.randomUUID();
        assertThatThrownBy(() -> gateway.holdEscrow(driver, order, "ORD-1", BigDecimal.TEN, "K"))
                .isInstanceOf(HttpServerErrorException.class);
        assertThatThrownBy(() -> gateway.refundEscrow(driver, order, "ORD-1", "COD", BigDecimal.TEN, List.of(order)))
                .isInstanceOf(HttpServerErrorException.class);
        assertThatThrownBy(() -> gateway.prepaidHold(java.util.Map.of("a", "b"), Duration.ofMillis(300), String.class))
                .isInstanceOf(HttpServerErrorException.class);
        assertThat(requests).hasSize(3);
        assertThat(requests.get(1)).contains("/driver-escrow/refund?driverId=" + driver)
                .contains("&paymentMethod=COD&amount=10&shipmentUnitIds=" + order);
    }

    @Test
    void readsAreRetriedOn503() {
        status = 503;
        assertThatThrownBy(() -> gateway.businessBalance(UUID.randomUUID()))
                .isInstanceOf(HttpServerErrorException.class);
        assertThat(requests).hasSize(3);
    }

    @Test
    void successReturnsBody() {
        var response = gateway.businessBalance(UUID.randomUUID());
        assertThat(response.getBody()).containsEntry("balance", 10);
        assertThat(new ArrayList<>(requests)).hasSize(1);
    }
}
