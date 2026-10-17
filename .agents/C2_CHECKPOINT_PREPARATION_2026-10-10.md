# C2 local checkpoint preparation

Date: 2026-10-10. Preparation only; no index mutation, commit or push.

HEAD: `54876b671f0346b091545ede662bd19e20de74be`.
Branch: `feature/dispatcher-service/agent-c1-contracts`.
Proposed commit: `feat(dispatcher): checkpoint approved C2 agent persistence contracts`.

## Exact new-file allowlist

These 32 verified files comprise 31 C2 source/spec files and the accepted C2 final review.
Hashes describe the current file bytes, not a Git tree after line-ending filters.

| Path                                                                              | SHA-256                                                            |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `.agents/C2_AGENT_PERSISTENCE_FINAL_REVIEW_2026-10-10.md`                         | `24375f18fbdda9cb461f56183b908ea2c7f307fd87489a9148df7f609b4a961b` |
| `dispatcher-service/src/agent/entities/agent-admission-receipt-metadata.spec.ts`  | `4c9cfc3f8858c8f58fe1c6f1d42b258111e451e01d66ffde507919ff9ebcaab8` |
| `dispatcher-service/src/agent/entities/agent-admission-receipt.entity.ts`         | `d157c006e7c3552ab80af6a30b2655bacd511c1a1f4b153ca12e429b4f32545e` |
| `dispatcher-service/src/agent/entities/agent-audit-log-metadata.spec.ts`          | `5196c539e6f4daca74fac4a9e513ae3281f590b6395b35cba31e73533475813a` |
| `dispatcher-service/src/agent/entities/agent-audit-log.entity.ts`                 | `6a71ae415a46c500bb86744cb3cb7dc0d76ca15a04f67cbde67127bf18c30d54` |
| `dispatcher-service/src/agent/entities/agent-budget-metadata.spec.ts`             | `03cbe491fb04de03a94a7b963ddff575a751d0ab6e2a3e02002257eb9899b3ee` |
| `dispatcher-service/src/agent/entities/agent-budget.entity.ts`                    | `75495cf89a25c31be207246230a7bbdb2dd756720965ea8dd17a8a8e7bf688b0` |
| `dispatcher-service/src/agent/entities/agent-c2-readiness.spec.ts`                | `2fbf17a8245f07994c007063f479bbcd56a94d4fc6269f7b0f7109636d55f4be` |
| `dispatcher-service/src/agent/entities/agent-case.entity.ts`                      | `4f8cc77c40afded008b12f0fac2f7fafdfdb9083cf6a665b0f871110d3f08768` |
| `dispatcher-service/src/agent/entities/agent-entity-metadata.spec.ts`             | `ab55a33e2f55db674587304734d95be777a5f559c6b8027f494d0554ab6b7a15` |
| `dispatcher-service/src/agent/entities/agent-evidence-metadata.spec.ts`           | `17928fb45a19d25f6b472abe160f37ac8c17a7e52d390d8b8d607578c4a715fd` |
| `dispatcher-service/src/agent/entities/agent-evidence.entity.ts`                  | `8b1727fcdf966365b2e6f2da35f4594436bed4a2193cf72ec16f771984a227b0` |
| `dispatcher-service/src/agent/entities/agent-retention-hold-metadata.spec.ts`     | `78fb70cc8e4b830430640eb142b3555fdfc113755b8797a388b13d7bf5ec4dfe` |
| `dispatcher-service/src/agent/entities/agent-retention-hold.entity.ts`            | `d71f687048db7857f18cb9d3fb6d7d90711c12f10764507968850607e3d7406a` |
| `dispatcher-service/src/agent/entities/agent-run-metadata.spec.ts`                | `5eacbc46ad899c1f3db62281c660393d316d6b0ed168c7bcb5d5ef3eacb92c5a` |
| `dispatcher-service/src/agent/entities/agent-run.entity.ts`                       | `8b43ac8b4d13d180ef31cf93d2ff56292ee500f5e6c6bd12932adafeb251494e` |
| `dispatcher-service/src/agent/entities/agent-worker-control-metadata.spec.ts`     | `ed016647507c371077f21b063a57093ecd9bf83e8b9d0faaf9fe66646e11339f` |
| `dispatcher-service/src/agent/entities/agent-worker-control.entity.ts`            | `2d8e29f7a9fd1b2d0a7fc25dfddcc247c510c6cb76ec446a180d2fcf1c740803` |
| `dispatcher-service/src/agent/persistence/agent-admission-receipt.mapper.spec.ts` | `869b0318e4612b5369abda327a0542a5d5855fb65902cfae8cb57c6f1f4c1847` |
| `dispatcher-service/src/agent/persistence/agent-admission-receipt.mapper.ts`      | `b40a002e56109031705240cc786b39cc425ac119355abfc009b24b733325af6c` |
| `dispatcher-service/src/agent/persistence/agent-audit-log.mapper.spec.ts`         | `7b98a59db3917eac803a6e24547ff36b2c656e50b56106a1844be11ff68991d3` |
| `dispatcher-service/src/agent/persistence/agent-audit-log.mapper.ts`              | `fda42502307da6c9461c1ef5f909deba0a66719dd1aa7cd8f6eb701167639ad6` |
| `dispatcher-service/src/agent/persistence/agent-budget.mapper.spec.ts`            | `a803b9df2e8d7e8c87da8b63f71958acf32823d67778846d6f25cfbfb221b0e0` |
| `dispatcher-service/src/agent/persistence/agent-budget.mapper.ts`                 | `05757f5dd9d7f5cc778a0dae9e5d4be38e79b14eaff19f452622564e397f347e` |
| `dispatcher-service/src/agent/persistence/agent-evidence.mapper.spec.ts`          | `cbf31aacb92c76a9cccf7364426e64c14877778356b6d9fb296a7e1ab2cb74e3` |
| `dispatcher-service/src/agent/persistence/agent-evidence.mapper.ts`               | `4c57dfe1c247a48348d5d19950b403ccea0c47016902d579abc0aa4420bb7a4f` |
| `dispatcher-service/src/agent/persistence/agent-persistence-mappers.spec.ts`      | `ccf4e9ce048f820de71f617e7a43091ed35739bc9cd917264b4e0dec7ee21369` |
| `dispatcher-service/src/agent/persistence/agent-persistence-mappers.ts`           | `9e4e7e17fefc17ae94ca3f0976e992c900d3f6bad2dbb1290d6bd71b3c320d30` |
| `dispatcher-service/src/agent/persistence/agent-retention-hold.mapper.spec.ts`    | `2b3bb95d9f2b3a01de56d5642eb90632059529de83d03a6ea23bfd0c866ace96` |
| `dispatcher-service/src/agent/persistence/agent-retention-hold.mapper.ts`         | `d53171b3f357ed07102f998421ce550769a2225908179be97ddf9d0e25db20c2` |
| `dispatcher-service/src/agent/persistence/agent-worker-control.mapper.spec.ts`    | `7be9d85518915f4a8230dc94d20a966035f850e8d966168bd56e6ff7da6571ac` |
| `dispatcher-service/src/agent/persistence/agent-worker-control.mapper.ts`         | `c32ca1b319ed00b124ffa7947494518feed33c99e7b3b260847e6a0c1aa869b8` |

## Shared-document C2-only snapshots

Only the content preceding the following C3 markers belongs to this checkpoint.
Hashes below use UTF-8 without BOM and LF-normalized text; no snapshot files were written.

| Shared document                                         | Excluded marker and all following content                         | C2-only SHA-256                                                    |
| ------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------ |
| `.agents/PROJECT_PROGRESS_AND_FLOWS.md`                 | `## Agent P1/C3: migration and persistence planning (2026-10-10)` | `4e93e03bf5cbbb2caae908ecf853b6da095bca190b865112467a5aef62fb5737` |
| `.agents/skills/dispatcher-service-management/SKILL.md` | `## Agent C3 migration and persistence plan (2026-10-10)`         | `36ee11d1d98253f847d4b061f5ea5cb85ce5ff4b74b8f6065f9324c0f19695ff` |

## Preparation and future commit gate

The intended checkpoint covers 34 paths: the 32 exact files above and C2-only hunks in two shared documents.
The index was checked and is empty. Dependencies, AppModule, business source and existing migrations have no tracked diff.
Baseline accepted and rerun in the previous planning turn: 850 tests / 32 suites; compile, Agent lint/format and whitespace passed.
Current refinement is documentation only; that baseline is historical verification, not a newly executed test run.

Exclude this preparation document, the C3 plan, all C3 documentation hunks, production credentials, generated outputs and unrelated files.
Before an authorized commit, recheck HEAD, these hashes, status, exact staged paths and the staged diff; stage explicit paths and a reviewed C2-only patch.
Do not stage the full shared documentation files, use git add ., overwrite their working copies or silently include C3 decisions in a C2 checkpoint.
No C2 commit was created by this preparation. The next approval can explicitly authorize the local checkpoint; no push is authorized.
