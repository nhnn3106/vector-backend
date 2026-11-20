package fit.iuh.se.paymentservice.client;

import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.retry.Retry;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.ResourceAccessException;

import java.io.IOException;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class ResilientTest {

    private CircuitBreaker breaker() {
        return ResilienceConfig.defaultCircuitBreakerRegistry().circuitBreaker("t");
    }

    private Retry retry() {
        return ResilienceConfig.newRetryRegistry(2, Duration.ofMillis(1)).retry("t");
    }

    private static HttpServerErrorException serverError(HttpStatus status) {
        return HttpServerErrorException.create(status, status.name(), null, null, null);
    }

    private static HttpClientErrorException clientError(HttpStatus status) {
        return HttpClientErrorException.create(status, status.name(), null, null, null);
    }

    @Test
    void clientErrorsNeverOpenTheBreaker() {
        CircuitBreaker breaker = breaker();
        for (int i = 0; i < 40; i++) {
            assertThatThrownBy(() -> Resilient.call(breaker, null, () -> {
                throw clientError(HttpStatus.NOT_FOUND);
            })).isInstanceOf(HttpClientErrorException.class);
        }
        assertThat(breaker.getState()).isEqualTo(CircuitBreaker.State.CLOSED);
        assertThat(Resilient.call(breaker, null, () -> "ok")).isEqualTo("ok");
    }

    @Test
    void serverErrorsAndTimeoutsOpenTheBreakerAfterThreshold() {
        CircuitBreaker breaker = breaker();
        AtomicInteger calls = new AtomicInteger();
        for (int i = 0; i < 10; i++) {
            int n = i;
            assertThatThrownBy(() -> Resilient.call(breaker, null, () -> {
                calls.incrementAndGet();
                if (n % 2 == 0) {
                    throw serverError(HttpStatus.SERVICE_UNAVAILABLE);
                }
                throw new ResourceAccessException("timeout", new IOException("read timed out"));
            })).isInstanceOfAny(HttpServerErrorException.class, ResourceAccessException.class);
        }
        assertThat(breaker.getState()).isEqualTo(CircuitBreaker.State.OPEN);

        assertThatThrownBy(() -> Resilient.call(breaker, null, () -> {
            calls.incrementAndGet();
            return "never";
        })).isInstanceOf(ResourceAccessException.class).hasMessageContaining("đang mở");
        assertThat(calls.get()).isEqualTo(10);
    }

    @Test
    void breakerStaysClosedBelowMinimumCalls() {
        CircuitBreaker breaker = breaker();
        for (int i = 0; i < 9; i++) {
            assertThatThrownBy(() -> Resilient.call(breaker, null, () -> {
                throw serverError(HttpStatus.INTERNAL_SERVER_ERROR);
            })).isInstanceOf(HttpServerErrorException.class);
        }
        assertThat(breaker.getState()).isEqualTo(CircuitBreaker.State.CLOSED);
    }

    @Test
    void noRetryWhenRetryIsNull() {
        AtomicInteger calls = new AtomicInteger();
        assertThatThrownBy(() -> Resilient.call(breaker(), null, () -> {
            calls.incrementAndGet();
            throw new ResourceAccessException("timeout");
        })).isInstanceOf(ResourceAccessException.class);
        assertThat(calls.get()).isEqualTo(1);
    }

    @Test
    void retriesIoAndGatewayErrorsUpToTwoExtraTimes() {
        AtomicInteger calls = new AtomicInteger();
        String result = Resilient.call(breaker(), retry(), () -> {
            if (calls.incrementAndGet() < 3) {
                throw serverError(HttpStatus.BAD_GATEWAY);
            }
            return "ok";
        });
        assertThat(result).isEqualTo("ok");
        assertThat(calls.get()).isEqualTo(3);

        AtomicInteger failing = new AtomicInteger();
        assertThatThrownBy(() -> Resilient.call(breaker(), retry(), () -> {
            failing.incrementAndGet();
            throw new ResourceAccessException("down");
        })).isInstanceOf(ResourceAccessException.class);
        assertThat(failing.get()).isEqualTo(3);
    }

    @Test
    void doesNotRetryClientErrorsOrPlain500() {
        AtomicInteger calls = new AtomicInteger();
        assertThatThrownBy(() -> Resilient.call(breaker(), retry(), () -> {
            calls.incrementAndGet();
            throw clientError(HttpStatus.BAD_REQUEST);
        })).isInstanceOf(HttpClientErrorException.class);
        assertThat(calls.get()).isEqualTo(1);

        calls.set(0);
        assertThatThrownBy(() -> Resilient.call(breaker(), retry(), () -> {
            calls.incrementAndGet();
            throw serverError(HttpStatus.INTERNAL_SERVER_ERROR);
        })).isInstanceOf(HttpServerErrorException.class);
        assertThat(calls.get()).isEqualTo(1);
    }

    @Test
    void openBreakerIsNotRetried() {
        CircuitBreaker breaker = breaker();
        breaker.transitionToOpenState();
        AtomicInteger calls = new AtomicInteger();
        assertThatThrownBy(() -> Resilient.call(breaker, retry(), () -> {
            calls.incrementAndGet();
            return "x";
        })).isInstanceOf(ResourceAccessException.class);
        assertThat(calls.get()).isZero();
    }

    @Test
    void doesNotRetryTimeouts() {
        AtomicInteger calls = new AtomicInteger();
        assertThatThrownBy(() -> Resilient.call(breaker(), retry(), () -> {
            calls.incrementAndGet();
            throw new ResourceAccessException("I/O error",
                    new java.net.http.HttpTimeoutException("request timed out"));
        })).isInstanceOf(ResourceAccessException.class);
        assertThat(calls.get()).isEqualTo(1);

        calls.set(0);
        assertThatThrownBy(() -> Resilient.call(breaker(), retry(), () -> {
            calls.incrementAndGet();
            throw new ResourceAccessException("I/O error", new java.net.SocketTimeoutException("Read timed out"));
        })).isInstanceOf(ResourceAccessException.class);
        assertThat(calls.get()).isEqualTo(1);
    }

    @Test
    void retriesConnectionRefused() {
        AtomicInteger calls = new AtomicInteger();
        assertThatThrownBy(() -> Resilient.call(breaker(), retry(), () -> {
            calls.incrementAndGet();
            throw new ResourceAccessException("I/O error", new java.net.ConnectException("Connection refused"));
        })).isInstanceOf(ResourceAccessException.class);
        assertThat(calls.get()).isEqualTo(3);
    }
}
