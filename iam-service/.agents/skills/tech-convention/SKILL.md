---
name: Tech Convention
description: Technical conventions, naming rules, and directory structure for the Spring Boot iam-service project.
---

# Tech Convention

This skill defines the strict technical and architectural conventions for the `iam-service` project. You MUST adhere to these rules whenever modifying the codebase.

## 1. Directory Structure

The project uses a standard layered architecture under the base package `fit.iuh.se.iamservice`. Always place files in their respective directories:

- `config`: Configuration classes (e.g., SecurityConfig).
- `controller`: REST APIs endpoints. Must end with `Controller`.
- `service`: Interfaces defining business logic. Must end with `Service`.
- `service/impl`: Implementations of the service interfaces. Must end with `ServiceImpl`.
- `repository`: Data access interfaces (Spring Data JPA). Must end with `Repository`.
- `model`: JPA Entities and database models.
- `dto`: Data Transfer Objects. Can be further divided into `request` and `response` packages if necessary.
- `exception`: Custom exceptions and Global Exception Handler (`@RestControllerAdvice`).
- `security`: Security logic (e.g., JWT filters, Custom UserDetailsService).
- `util`: Helper and utility classes.

## 2. Naming Conventions

- **Classes, Interfaces, Enums**: `PascalCase` (e.g., `UserService`, `AuthRequest`).
- **Methods, Variables**: `camelCase` (e.g., `getUserById`, `emailAddress`).
- **Constants**: `SCREAMING_SNAKE_CASE` (e.g., `MAX_RETRY_COUNT`).
- **Packages**: `lowercase` (e.g., `controller`, `service`).

## 3. REST API Conventions

- **HTTP Verbs**: Use correct HTTP methods:
  - `GET`: Retrieve data
  - `POST`: Create data
  - `PUT`: Update data entirely
  - `PATCH`: Update data partially
  - `DELETE`: Delete data
- **URI Structure**: URIs must be plural nouns and use kebab-case (e.g., `/api/v1/users`, `/api/v1/user-profiles`).
- **Response Format**: Use a consistent response wrapper for APIs if possible, or standard ResponseEntity with clear HTTP status codes.

## 4. Data Access & Entities

- Use Spring Data JPA (`JpaRepository`).
- Entities must use Lombok annotations to reduce boilerplate: `@Getter`, `@Setter`, `@NoArgsConstructor`, `@AllArgsConstructor`, `@Builder`.
- Avoid using `@Data` on JPA entities to prevent issues with `hashCode()` and `equals()` involving lazy-loaded collections.

## 5. Validation & Exception Handling

- Validate incoming DTOs in the controller level using Jakarta Validation (`@Valid`, `@NotNull`, `@NotBlank`, etc.).
- Do not handle exceptions in controllers. Instead, throw custom exceptions and use a centralized `@RestControllerAdvice` to catch them and format error responses consistently.
