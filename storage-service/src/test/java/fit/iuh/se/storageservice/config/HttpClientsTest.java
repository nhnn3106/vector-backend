package fit.iuh.se.storageservice.config;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestTemplate;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class HttpClientsTest {

    private static final Duration READ_TIMEOUT = Duration.ofMillis(500);

    private HttpServer server;
    private String baseUrl;

    @BeforeEach
    void startServer() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/slow", exchange -> {
            try {
                Thread.sleep(3000);
                reply(exchange, "late");
            } catch (Exception ignored) {
                exchange.close();
            }
        });
        server.createContext("/fast", exchange -> reply(exchange, "hello"));
        server.createContext("/redirect", exchange -> {
            exchange.getResponseHeaders().add("Location", "/fast");
            exchange.sendResponseHeaders(302, -1);
            exchange.close();
        });
        server.start();
        baseUrl = "http://127.0.0.1:" + server.getAddress().getPort();
    }

    @AfterEach
    void stopServer() {
        server.stop(0);
    }

    private static void reply(com.sun.net.httpserver.HttpExchange exchange, String body) throws java.io.IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.sendResponseHeaders(200, bytes.length);
        exchange.getResponseBody().write(bytes);
        exchange.close();
    }

    @Test
    void restTemplateTimesOutWhenServerIsSlow() {
        RestTemplate template = new RestTemplate(HttpClients.requestFactory(Duration.ofSeconds(2), READ_TIMEOUT));
        long start = System.nanoTime();
        assertThrows(ResourceAccessException.class, () -> template.getForObject(baseUrl + "/slow", String.class));
        long elapsedMs = (System.nanoTime() - start) / 1_000_000;
        assertTrue(elapsedMs <= READ_TIMEOUT.toMillis() + 1000, "took " + elapsedMs + "ms");
    }

    @Test
    void restClientTimesOutWhenServerIsSlow() {
        RestClient client = RestClient.builder()
                .requestFactory(HttpClients.requestFactory(Duration.ofSeconds(2), READ_TIMEOUT))
                .baseUrl(baseUrl).build();
        long start = System.nanoTime();
        assertThrows(ResourceAccessException.class, () -> client.get().uri("/slow").retrieve().body(String.class));
        long elapsedMs = (System.nanoTime() - start) / 1_000_000;
        assertTrue(elapsedMs <= READ_TIMEOUT.toMillis() + 1000, "took " + elapsedMs + "ms");
    }

    @Test
    void fastResponseReturnsBody() {
        RestTemplate template = new RestTemplate(HttpClients.requestFactory(Duration.ofSeconds(2), READ_TIMEOUT));
        assertEquals("hello", template.getForObject(baseUrl + "/fast", String.class));
    }

    @Test
    void redirectsAreNotFollowed() {
        RestClient client = RestClient.builder()
                .requestFactory(HttpClients.requestFactory(Duration.ofSeconds(2), READ_TIMEOUT))
                .baseUrl(baseUrl).build();
        var response = client.get().uri("/redirect").retrieve()
                .onStatus(status -> status.is3xxRedirection(), (req, res) -> { })
                .toBodilessEntity();
        assertEquals(302, response.getStatusCode().value());
    }
}
