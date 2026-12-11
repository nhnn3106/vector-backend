package fit.iuh.se.orderservice.client;

import com.sun.net.httpserver.HttpServer;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.ResourceAccessException;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class AiRoutingGatewayTest {

    private HttpServer server;
    private final AtomicInteger requests = new AtomicInteger();
    private CircuitBreakerRegistry breakers;
    private AiRoutingGateway gateway;

    /** delayMs > 0: trả lời chậm hơn read timeout của báo giá (200 ms trong test). */
    private void start(int status, long delayMs) throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            requests.incrementAndGet();
            if (delayMs > 0) {
                try {
                    Thread.sleep(delayMs);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
            exchange.sendResponseHeaders(status, -1);
            exchange.close();
        });
        server.setExecutor(java.util.concurrent.Executors.newCachedThreadPool());
        server.start();
        breakers = ResilienceConfig.defaultCircuitBreakerRegistry();
        gateway = new AiRoutingGateway("http://127.0.0.1:" + server.getAddress().getPort(), "key", 200, 3000,
                breakers, ResilienceConfig.newRetryRegistry(2, Duration.ofMillis(1)),
                ResilienceConfig.newPricingBreakerConfig(10, 5, 50f, Duration.ofSeconds(30), 2));
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    @Test
    void quoteReturning503IsNotRetriedAndDoesNotOpenBreaker() throws IOException {
        start(503, 0);
        for (int i = 0; i < 12; i++) {
            assertThatThrownBy(() -> gateway.quote(Map.of("a", 1), String.class))
                    .isInstanceOf(HttpServerErrorException.class);
        }
        assertThat(requests.get()).isEqualTo(12);
        assertThat(breakers.circuitBreaker(ResilienceConfig.AI_ROUTING_PRICING).getState())
                .isEqualTo(CircuitBreaker.State.CLOSED);
    }

    @Test
    void quoteTimeoutsOpenBreakerThenFailFast() throws IOException {
        start(200, 1000);
        for (int i = 0; i < 5; i++) {
            assertThatThrownBy(() -> gateway.quote(Map.of("a", 1), String.class))
                    .isInstanceOf(ResourceAccessException.class);
        }
        assertThat(requests.get()).isEqualTo(5);
        assertThat(breakers.circuitBreaker(ResilienceConfig.AI_ROUTING_PRICING).getState())
                .isEqualTo(CircuitBreaker.State.OPEN);

        long start = System.nanoTime();
        assertThatThrownBy(() -> gateway.quote(Map.of("a", 1), String.class))
                .isInstanceOf(ResourceAccessException.class);
        assertThat((System.nanoTime() - start) / 1_000_000).isLessThan(50);
        assertThat(requests.get()).isEqualTo(5);
    }

    @Test
    void quoteBreakerIsSeparateFromRainBreaker() throws IOException {
        start(503, 0);
        for (int i = 0; i < 4; i++) {
            assertThatThrownBy(() -> gateway.rainWindow(10.0, 106.0,
                    java.time.LocalDateTime.now(), java.time.LocalDateTime.now().plusHours(1), String.class))
                    .isInstanceOfAny(HttpServerErrorException.class, ResourceAccessException.class);
        }
        assertThat(breakers.circuitBreaker(ResilienceConfig.AI_ROUTING).getState())
                .isEqualTo(CircuitBreaker.State.OPEN);
        int before = requests.get();
        assertThatThrownBy(() -> gateway.quote(Map.of("a", 1), String.class))
                .isInstanceOf(HttpServerErrorException.class);
        assertThat(requests.get()).isEqualTo(before + 1);
    }
}
