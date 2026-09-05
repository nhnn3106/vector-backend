# Build stage
FROM maven:3.9.11-eclipse-temurin-21-alpine AS builder
WORKDIR /app
COPY pom.xml ./
RUN --mount=type=cache,id=vector-maven-repository,target=/root/.m2,sharing=locked \
    mvn -B -ntp -Dmaven.wagon.http.retryHandler.count=5 dependency:go-offline
COPY src ./src
RUN --mount=type=cache,id=vector-maven-repository,target=/root/.m2,sharing=locked \
    mvn -B -ntp -DskipTests -Dmaven.wagon.http.retryHandler.count=5 package

# Run stage
FROM eclipse-temurin:21-jre-alpine
WORKDIR /app
RUN addgroup -S app && adduser -S app -G app
COPY --from=builder --chown=app:app /app/target/*.jar app.jar
USER app
EXPOSE 8084
ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -jar app.jar"]
