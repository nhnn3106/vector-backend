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
  - `POST /v1/auth/social`
  - `POST /v1/auth/role`
  - `GET /v1/auth/me`

### Controller: `AdminKycController`
- **Base Path**: `/v1/admin/kyc`
- **Endpoints**:
  - `GET /v1/admin/kyc/drivers`
  - `GET /v1/admin/kyc/enterprises`
  - `PUT /v1/admin/kyc/drivers/{id}/verify`
  - `PUT /v1/admin/kyc/enterprises/{id}/verify`

## 3. Services

### Service: `UserEventPublisherService`
- **Operations**:
  - `publishDriverCreated`
  - `publishBusinessCreated`

### Service: `ZaloZnsService`
- **Operations**:
  - `sendOtpSms`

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
  - `socialLogin`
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

