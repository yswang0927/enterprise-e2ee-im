# syntax=docker/dockerfile:1

# Stage 1: Build React + matrix-js-sdk frontend
FROM node:22-alpine AS frontend-build
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# Stage 2: Build Spring Boot 4 backend (Java 21)
FROM maven:3.9-eclipse-temurin-21-alpine AS backend-build
WORKDIR /app
COPY pom.xml ./
RUN mvn -B -q dependency:go-offline
COPY src ./src
COPY --from=frontend-build /app/src/main/resources/static ./src/main/resources/static
RUN mvn -B package -DskipTests

# Stage 3: Minimal hardened JRE runtime
FROM eclipse-temurin:21-jre-alpine
RUN apk add --no-cache curl     && addgroup -S matrix && adduser -S matrix -G matrix     && mkdir -p /app/data/media && chown -R matrix:matrix /app
WORKDIR /app
COPY --from=backend-build --chown=matrix:matrix /app/target/*.jar /app/app.jar

USER matrix
EXPOSE 8008 5701

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3   CMD curl -fsS http://localhost:8008/actuator/health/liveness || exit 1

ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75.0", "-XX:+UseG1GC", "-jar", "/app/app.jar"]
