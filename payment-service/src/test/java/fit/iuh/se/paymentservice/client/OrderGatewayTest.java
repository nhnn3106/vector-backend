package fit.iuh.se.paymentservice.client;

import com.sun.net.httpserver.HttpServer;
import fit.iuh.se.paymentservice.config.HttpClients;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestTemplate;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class OrderGatewayTest {

    private HttpServer server;
    private final AtomicInteger requests = new AtomicInteger();
    private volatile int status = 503;
    private CircuitBreakerRegistry breakers;
    private OrderGateway gateway;

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            requests.incrementAndGet();
            exchange.sendResponseHeaders(status, -1);
            exchange.close();
        });
        server.start();
        breakers = ResilienceConfig.defaultCircuitBreakerRegistry();
        gateway = new OrderGateway(
                new RestTemplate(HttpClients.requestFactory(Duration.ofSeconds(1), Duration.ofSeconds(1))),
                "http://127.0.0.1:" + server.getAddress().getPort(), "key",
                breakers, ResilienceConfig.newRetryRegistry(2, Duration.ofMillis(1)));
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    @Test
    void persistentServerErrorOpensBreakerThenFailsFast() {
        for (int i = 0; i < 4; i++) {
            assertThatThrownBy(() -> gateway.revenueContext(List.of("o1")))
                    .isInstanceOfAny(HttpServerErrorException.class, ResourceAccessException.class);
        }
        assertThat(breakers.circuitBreaker(ResilienceConfig.ORDER).getState()).isEqualTo(CircuitBreaker.State.OPEN);
        int before = requests.get();

        long start = System.nanoTime();
        assertThatThrownBy(() -> gateway.codCollectionContract("o1", "d1", ""))
                .isInstanceOf(ResourceAccessException.class);
        assertThat((System.nanoTime() - start) / 1_000_000).isLessThan(50);
        assertThat(requests.get()).isEqualTo(before);
    }

    @Test
    void clientErrorsPassThroughWithoutOpeningBreaker() {
        status = 404;
        for (int i = 0; i < 15; i++) {
            assertThatThrownBy(() -> gateway.codCollectionContract("o1", "d1", ""))
                    .isInstanceOf(HttpClientErrorException.NotFound.class);
        }
        assertThat(requests.get()).isEqualTo(15);
        assertThat(breakers.circuitBreaker(ResilienceConfig.ORDER).getState()).isEqualTo(CircuitBreaker.State.CLOSED);
    }
}
