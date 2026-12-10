package fit.iuh.se.iamservice.service;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClientException;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class GeminiModelFallbackTest {

    /** Trả lần lượt kết quả đã định cho mỗi lần gọi; ghi lại model được gọi. */
    static class ScriptedService extends GeminiDocumentVisionService {
        final Deque<Object> script = new ArrayDeque<>();
        final List<String> calls = new ArrayList<>();
        int sleeps;

        ScriptedService(String model, String fallbacks, Object... results) {
            super("test-key", model, fallbacks);
            for (Object r : results) script.add(r);
        }

        @Override
        String postToModel(String model, Map<String, Object> requestBody) {
            calls.add(model);
            Object next = script.poll();
            if (next instanceof RestClientException e) throw e;
            return (String) next;
        }

        @Override
        void sleep(long millis) {
            sleeps++;
        }
    }

    private static HttpServerErrorException overloaded() {
        return HttpServerErrorException.create(HttpStatus.SERVICE_UNAVAILABLE, "Service Unavailable",
                HttpHeaders.EMPTY, "{\"error\":{\"status\":\"UNAVAILABLE\"}}".getBytes(), null);
    }

    private static HttpClientErrorException clientError(HttpStatus status) {
        return HttpClientErrorException.create(status, status.getReasonPhrase(), HttpHeaders.EMPTY, new byte[0], null);
    }

    @Test
    void primaryOkCallsOnlyPrimary() {
        ScriptedService s = new ScriptedService("a", "b,c", "ok");
        assertThat(s.callWithFallback(Map.of())).isEqualTo("ok");
        assertThat(s.calls).containsExactly("a");
        assertThat(s.sleeps).isZero();
    }

    @Test
    void overloadRetriesSameModelOnceThenSucceeds() {
        ScriptedService s = new ScriptedService("a", "b", overloaded(), "ok");
        assertThat(s.callWithFallback(Map.of())).isEqualTo("ok");
        assertThat(s.calls).containsExactly("a", "a");
        assertThat(s.sleeps).isEqualTo(1);
    }

    @Test
    void overloadTwiceMovesToFallback() {
        ScriptedService s = new ScriptedService("a", "b", overloaded(), overloaded(), "ok-b");
        assertThat(s.callWithFallback(Map.of())).isEqualTo("ok-b");
        assertThat(s.calls).containsExactly("a", "a", "b");
    }

    @Test
    void rateLimitIsTreatedLikeOverload() {
        ScriptedService s = new ScriptedService("a", "b",
                clientError(HttpStatus.TOO_MANY_REQUESTS), clientError(HttpStatus.TOO_MANY_REQUESTS), "ok-b");
        assertThat(s.callWithFallback(Map.of())).isEqualTo("ok-b");
        assertThat(s.calls).containsExactly("a", "a", "b");
    }

    @Test
    void timeoutAndMissingModelSkipStraightToNextModel() {
        ScriptedService s = new ScriptedService("a", "b,c",
                new ResourceAccessException("Read timed out"), clientError(HttpStatus.NOT_FOUND), "ok-c");
        assertThat(s.callWithFallback(Map.of())).isEqualTo("ok-c");
        assertThat(s.calls).containsExactly("a", "b", "c");
        assertThat(s.sleeps).isZero();
    }

    @Test
    void badRequestStopsWithoutTryingOtherModels() {
        ScriptedService s = new ScriptedService("a", "b", clientError(HttpStatus.BAD_REQUEST));
        assertThatThrownBy(() -> s.callWithFallback(Map.of())).isInstanceOf(HttpClientErrorException.BadRequest.class);
        assertThat(s.calls).containsExactly("a");
    }

    @Test
    void allModelsOverloadedThrowsLastError() {
        ScriptedService s = new ScriptedService("a", "b",
                overloaded(), overloaded(), overloaded(), overloaded());
        assertThatThrownBy(() -> s.callWithFallback(Map.of())).isInstanceOf(HttpServerErrorException.class);
        assertThat(s.calls).containsExactly("a", "a", "b", "b");
    }

    @Test
    void modelChainTrimsAndDropsDuplicatesAndBlanks() {
        assertThat(GeminiDocumentVisionService.modelChain(" a ", "b, a ,,c ")).containsExactly("a", "b", "c");
        assertThat(GeminiDocumentVisionService.modelChain("a", "")).containsExactly("a");
        assertThat(GeminiDocumentVisionService.modelChain("", null)).containsExactly("gemini-3.5-flash-lite");
    }
}
