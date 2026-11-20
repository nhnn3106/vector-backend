package fit.iuh.se.orderservice.client;

import com.sun.net.httpserver.HttpServer;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.ResourceAccessException;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class DispatcherGatewayTest {

    private HttpServer server;
    private final AtomicInteger requests = new AtomicInteger();
    private volatile int status = 503;
    private CircuitBreakerRegistry breakers;
    private DispatcherGateway gateway;

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            requests.incrementAndGet();
            byte[] body = status == 200 ? "{\"demandRatio\":1.5}".getBytes() : new byte[0];
            if (status == 200) {
                exchange.getResponseHeaders().add("Content-Type", "application/json");
            }
            exchange.sendResponseHeaders(status, body.length == 0 ? -1 : body.length);
            if (body.length > 0) {
                exchange.getResponseBody().write(body);
            }
            exchange.close();
        });
        server.start();
        breakers = ResilienceConfig.defaultCircuitBreakerRegistry();
        gateway = new DispatcherGateway("http://127.0.0.1:" + server.getAddress().getPort(), "key", 1500, 3000,
                breakers, ResilienceConfig.newRetryRegistry(2, Duration.ofMillis(1)));
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    @Test
    void persistentServerErrorOpensBreakerThenFailsFast() {
        for (int i = 0; i < 4; i++) {
            assertThatThrownBy(() -> gateway.demandPressure(10.7, 106.6, String.class))
                    .isInstanceOfAny(HttpServerErrorException.class, ResourceAccessException.class);
        }
        // Lần thử thứ 10 tới server là lần đủ ngưỡng tối thiểu nên breaker mở, các lần retry sau đó bị chặn.
        assertThat(requests.get()).isEqualTo(10);
        assertThat(breakers.circuitBreaker(ResilienceConfig.DISPATCHER).getState())
                .isEqualTo(CircuitBreaker.State.OPEN);

        long start = System.nanoTime();
        assertThatThrownBy(() -> gateway.demandPressure(10.7, 106.6, String.class))
                .isInstanceOf(ResourceAccessException.class);
        long elapsedMs = (System.nanoTime() - start) / 1_000_000;
        assertThat(elapsedMs).isLessThan(50);
        assertThat(requests.get()).isEqualTo(10);
    }

    @Test
    void clientErrorsPassThroughAndNeverOpenBreaker() {
        status = 404;
        for (int i = 0; i < 15; i++) {
            assertThatThrownBy(() -> gateway.completedPickups(UUID.randomUUID(), String.class))
                    .isInstanceOf(HttpClientErrorException.NotFound.class);
        }
        assertThat(requests.get()).isEqualTo(15);
        assertThat(breakers.circuitBreaker(ResilienceConfig.DISPATCHER).getState())
                .isEqualTo(CircuitBreaker.State.CLOSED);
    }

    @Test
    void successfulCallReturnsBody() {
        status = 200;
        Pressure pressure = gateway.demandPressure(10.7, 106.6, Pressure.class);
        assertThat(pressure.demandRatio()).isEqualTo(1.5);
    }

    record Pressure(Double demandRatio) {
    }
}
