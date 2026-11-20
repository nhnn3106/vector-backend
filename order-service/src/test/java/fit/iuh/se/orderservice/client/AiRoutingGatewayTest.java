package fit.iuh.se.orderservice.client;

import com.sun.net.httpserver.HttpServer;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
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

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            requests.incrementAndGet();
            exchange.sendResponseHeaders(503, -1);
            exchange.close();
        });
        server.start();
        breakers = ResilienceConfig.defaultCircuitBreakerRegistry();
        gateway = new AiRoutingGateway("http://127.0.0.1:" + server.getAddress().getPort(), "key", 5000, 3000,
                breakers, ResilienceConfig.newRetryRegistry(2, Duration.ofMillis(1)));
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    @Test
    void quoteReturning503OpensBreakerThenFailsFast() {
        for (int i = 0; i < 4; i++) {
            assertThatThrownBy(() -> gateway.quote(Map.of("a", 1), String.class))
                    .isInstanceOfAny(HttpServerErrorException.class, ResourceAccessException.class);
        }
        assertThat(breakers.circuitBreaker(ResilienceConfig.AI_ROUTING).getState())
                .isEqualTo(CircuitBreaker.State.OPEN);
        int before = requests.get();

        long start = System.nanoTime();
        assertThatThrownBy(() -> gateway.quote(Map.of("a", 1), String.class))
                .isInstanceOf(ResourceAccessException.class);
        assertThat((System.nanoTime() - start) / 1_000_000).isLessThan(50);
        assertThat(requests.get()).isEqualTo(before);
    }
}
