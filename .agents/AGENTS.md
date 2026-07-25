# Vector Backend Global Rules

## IAM Service Rules

You must strictly follow these rules when working in the `iam-service` project:

1. **Tech Convention Compliance**: All new code, refactoring, and directory structure modifications MUST adhere to the `Tech Convention` skill defined in `.agents/iam-service/skills/tech-convention/SKILL.md`. Before creating any new classes or modifying the project structure, review this skill to ensure naming, packaging, and architectural rules are strictly maintained. Do not deviate from these conventions under any circumstances unless explicitly requested by the user.

2. **Git Workflow Compliance**: When creating branches or writing commit messages for this service, you MUST adhere to the `Git Workflow` skill loaded from the global directory (`.agents/skills/git-workflow/SKILL.md`). Ensure the branch prefix is `*/iam-service/*` and the commit scope is `(iam-service)`.
