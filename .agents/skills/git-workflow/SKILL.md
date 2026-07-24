---
name: Git Workflow
description: Global Git conventions for branching and commit messages across all microservices in the vector-backend monorepo.
---

# Git Workflow & Conventions

This skill defines the Git branching and commit message conventions for the `vector-backend` monorepo. Since this repo contains multiple microservices, it is critical to namespace branches and commits by service.

## 1. Commit Message Convention

We follow the [Conventional Commits](https://www.conventionalcommits.org/) specification with a **mandatory scope** indicating the service being modified.

**Format:**
```
<type>(<scope>): <subject>

[optional body]
```

**Types:**
- `feat`: A new feature
- `fix`: A bug fix
- `docs`: Documentation only changes
- `style`: Changes that do not affect the meaning of the code (white-space, formatting, etc)
- `refactor`: A code change that neither fixes a bug nor adds a feature
- `perf`: A code change that improves performance
- `test`: Adding missing tests or correcting existing tests
- `chore`: Changes to the build process or auxiliary tools and libraries

**Scope:**
The scope MUST be the name of the microservice.
- For IAM Service: `iam-service`
- For global/repo-level changes: `global` or `infra`

**Example Commits for iam-service:**
- `feat(iam-service): implement JWT authentication filter`
- `fix(iam-service): resolve NullPointerException in OtpService`
- `chore(iam-service): update spring-boot version`

## 2. Branch Naming Convention

All branches must follow a specific pattern that includes the type of work and the target service.

**Format:**
```
<type>/<service-name>/<short-description>
```

**Branch Types:**
- `feature/`: For new features
- `bugfix/`: For fixing bugs in development
- `hotfix/`: For urgent fixes in production
- `release/`: For release branches
- `chore/`: For maintenance tasks

**Specific Rules for `iam-service`:**
Whenever you are working on a task related to the IAM Service, your branch name MUST start with `*/iam-service/*`.
- Example: `feature/iam-service/social-login`
- Example: `bugfix/iam-service/otp-validation-error`
- Example: `chore/iam-service/setup-swagger`

## 3. Workflow Rules
1. **Never commit directly to `main` or `master`.** Always create a new branch following the conventions above.
2. Ensure all commits have meaningful messages and correct scopes.
3. When making a commit, always double-check the `git status` to ensure you are not accidentally committing files from another service into your current service's branch.
