# Build stage
FROM maven:3.9.11-eclipse-temurin-17-alpine AS builder
WORKDIR /app
COPY pom.xml ./
RUN --mount=type=cache,id=vector-maven-repository,target=/root/.m2,sharing=locked \
    mvn -B -ntp -Dmaven.wagon.http.retryHandler.count=5 dependency:go-offline
COPY src ./src
RUN --mount=type=cache,id=vector-maven-repository,target=/root/.m2,sharing=locked \
    mvn -B -ntp -DskipTests -Dmaven.wagon.http.retryHandler.count=5 package

# Run stage
FROM eclipse-temurin:17-jre-alpine
WORKDIR /app
COPY --from=builder /app/target/*.jar app.jar
EXPOSE 8080
ENTRYPOINT ["sh", "-c", "java $JAVA_OPTS -jar app.jar"]
