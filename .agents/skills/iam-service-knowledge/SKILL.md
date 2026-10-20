---
name: iam-service-knowledge
description: Knowledge about database tables, entities, controllers, and services for iam-service
---
# iam-service Knowledge Base

## 1. Database & Entities

### Entity: `Driver`
- **Table Name**: `drivers`
- **Fields**:
  - `id` (`UUID`)
  - `user` (`User`)
  - `fullName` (`String`)
  - `nationalId` (`String`)
  - `nationalIdFrontUrl` (`String`)
  - `nationalIdBackUrl` (`String`)
  - `licenseNumber` (`String`)
  - `licenseClass` (`String`)
  - `licenseFrontUrl` (`String`)
  - `licenseBackUrl` (`String`)
  - `rejectReason` (`String`)
  - `verifiedBy` (`User`)
  - `verifiedAt` (`Instant`)
  - `expiresAt` (`Instant`)
  - `createdAt` (`Instant`)
  - `updatedAt` (`Instant`)

### Entity: `Role`
- **Table Name**: `roles`
- **Fields**:
  - `id` (`UUID`)
  - `name` (`RoleType`)
  - `description` (`String`)

### Entity: `VerifyStatus`
- **Table Name**: `N/A`
- **Fields**:

### Entity: `Session`
- **Table Name**: `sessions`
- **Fields**:
  - `id` (`UUID`)
  - `user` (`User`)
  - `refreshToken` (`String`)
  - `expiresAt` (`Instant`)
  - `deviceInfo` (`String`)
  - `ipAddress` (`String`)
  - `createdAt` (`Instant`)

### Entity: `User`
- **Table Name**: `users`
- **Fields**:
  - `id` (`UUID`)
  - `phoneNumber` (`String`)
  - `email` (`String`)
  - `passwordHash` (`String`)
  - `displayName` (`String`)
  - `avatarUrl` (`String`)
  - `lockedUntil` (`Instant`)
  - `providerId` (`String`)
  - `createdAt` (`Instant`)
  - `updatedAt` (`Instant`)
  - `deletedAt` (`Instant`)
  - `userProfile` (`UserProfile`)
  - `driverProfile` (`Driver`)
  - `enterpriseProfile` (`Enterprise`)

### Entity: `Enterprise`
- **Table Name**: `enterprises`
- **Fields**:
  - `id` (`UUID`)
  - `user` (`User`)
  - `companyLegalName` (`String`)
  - `taxCode` (`String`)
  - `businessLicenseUrl` (`String`)
  - `rejectReason` (`String`)
  - `verifiedBy` (`User`)
  - `verifiedAt` (`Instant`)
  - `createdAt` (`Instant`)
  - `updatedAt` (`Instant`)

### Entity: `UserProfile`
- **Table Name**: `user_profiles`
- **Fields**:
  - `userId` (`UUID`)
  - `user` (`User`)
  - `dob` (`LocalDate`)
  - `gender` (`String`)
  - `address` (`String`)
  - `contactAddress` (`String`)
  - `identityCardNumber` (`String`)
  - `identityCardIssueDate` (`LocalDate`)
  - `identityCardIssuePlace` (`String`)
  - `identityCardFrontImageUrl` (`String`)
  - `identityCardBackImageUrl` (`String`)

### Entity: `Permission`
- **Table Name**: `permissions`
- **Fields**:
  - `id` (`UUID`)
  - `name` (`String`)
  - `description` (`String`)

### Entity: `AuditLog`
- **Table Name**: `audit_logs`
- **Fields**:
  - `id` (`UUID`)
  - `actorUser` (`User`)
  - `action` (`String`)
  - `targetType` (`String`)
  - `targetId` (`UUID`)
  - `metadata` (`String`)
  - `createdAt` (`Instant`)

## 2. Controllers

### Controller: `AuthController`
- **Base Path**: `/v1/auth`
- **Endpoints**:
  - `POST /v1/auth/login`
  - `POST /v1/auth/register`
  - `POST /v1/auth/register-enterprise`
  - `POST /v1/auth/check-exists`
  - `POST /v1/auth/logout`
  - `POST /v1/auth/refresh`
  - `POST /v1/auth/role`
  - `GET /v1/auth/me`

### Controller: `AdminKycController`
- **Base Path**: `/v1/admin/kyc`
- **Endpoints**:
  - `GET /v1/admin/kyc/drivers`
  - `GET /v1/admin/kyc/enterprises`
  - `PUT /v1/admin/kyc/drivers/{id}/verify`
  - `PUT /v1/admin/kyc/enterprises/{id}/verify`

## Ownership response contract

- `dto/response/EnterpriseOwnerResponse`: immutable response containing non-null
  `enterpriseId` and `userId` (both UUIDs).
- Source: `Enterprise.id` and `Enterprise.user.id`. The IAM user ID is the wallet
  key; it must not be replaced by the dispatcher/admin caller ID.
- `EnterpriseOwnershipService.getOwner(enterpriseId, authentication)` is implemented
  by `EnterpriseOwnershipServiceImpl` with constructor injection and a read-only
  transaction. It accepts only authenticated IAM UUID identities.
- `BUSINESS` can resolve only its own enterprise via `findByUserId`; `SUPER_ADMIN`
  (the only staff role since DISPATCHER was retired 2026-10-20) can resolve a selected enterprise via `findById`. IAM authorities
  use their existing unprefixed names. Other roles are denied before database lookup.
- Missing/anonymous/invalid identity returns 401; unauthorized ownership access 403;
  missing enterprise ID 400; an absent enterprise queried by staff 404; an unresolved
  owner 503. `EnterpriseOwnershipExceptionHandler`, scoped to the ownership controller,
  maps database/transaction failures to sanitized 503 responses and unexpected failures
  to 500. Invalid UUID path parameters return 400.
- `EnterpriseOwnershipServiceImplTest`: 11 tests pass (2026-09-05), covering caller
  identity, role/ownership isolation, delegated wallet ownership, and missing data.
- `EnterpriseOwnershipController`: `GET /v1/enterprises/{enterpriseId}/owner`, exposed
  through Gateway at `/api/v1/enterprises/{enterpriseId}/owner`. Response uses the existing
  `AuthResponse` wrapper: `{status, message, data: {enterpriseId, userId}}`; errors have
  `data: null`. IAM verifies the original Bearer token and the service checks ownership.
- `SecurityConfig` returns a JSON 401 for unauthenticated ownership requests while
  retaining the existing entry point for other protected routes. No public auth prefix
  was extended. Gateway routing and its context map are synchronized.
- HTTP tests use the real IAM JWT filter, signed tokens, security chain and service
  with a mocked repository. Gateway tests use its real auth middleware and HTTP proxy
  against local stub upstreams. This is not a Docker E2E run.
- Order uses this IAM owner as `businessUserId`, the canonical Payment wallet key.

## 3. Services

### Service: `UserEventPublisherService`
- **Operations**:
  - `publishDriverCreated`
  - `publishBusinessCreated`
  - `publishDriverVerified` (`user.exchange`, `user.driver.verified`; Fleet consumer is order-independent and idempotent)

### Service: `SmsOtpSender` (interface)
- Chọn bằng `app.sms.provider` / env `SMS_PROVIDER`: `log` (dev, in OTP ra log) | `esms` (eSMS.vn brandname)
- **Operations**:
  - `sendOtp`

### Service: `AdminKycService`
- **Operations**:
  - `getDrivers`
  - `getEnterprises`
  - `verifyDriver`
  - `verifyEnterprise`

### Service: `AuthService`
- **Operations**:
  - `login`
  - `register`
  - `registerEnterprise`
  - `logout`
  - `refresh`
  - `checkExists`
  - `setRole`
  - `getMe`

### Service: `ResendEmailService`
- **Operations**:
  - `sendOtpEmail`

### Service: `OtpService`
- **Operations**:
  - `generateOtp`
  - `validateOtp`
  - `saveRegisterToken`
  - `getEmailFromRegisterToken`
  - `deleteRegisterToken`

### Service: `UserEventListener`
- **Operations**:
  - `handleDriverCreated`
  - `handleBusinessCreated`
  - `handleDriverSetupCompleted`

