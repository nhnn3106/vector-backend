# Codex working guide

Before changing this repository, read `.agents/AGENTS.md` and follow every rule that applies to the target service.

## Available local skills

- IAM architecture and naming: `.agents/iam-service/skills/tech-convention/SKILL.md`.
- Git branches and commit messages: `.agents/skills/git-workflow/SKILL.md`.
- Synchronized IAM/Fleet mock data: `.agents/skills/seed_mock_data/SKILL.md`.

When a task matches a skill, read its complete `SKILL.md` before acting. Resolve relative paths from the skill directory and prefer the scripts supplied by that skill.

## Database safety

- Never print database passwords, JWT secrets, or complete credential-bearing connection strings.
- Inspect the exact target databases before a reset.
- Use `npm run check` before `npm run seed:reset` in `.agents/skills/seed_mock_data/scripts`.
- Run destructive reset commands only after the user explicitly requests a reset or deletion.
- IAM and Fleet driver records must share the same IAM `user_id`; validate this before reporting success.

## Repository workflow

- Preserve unrelated working-tree changes.
- Use CodeGraph first when a `.codegraph/` directory is present.
- Run focused builds/tests for every modified service.
- Do not push commits or mutate remote systems unless the user explicitly asks.
