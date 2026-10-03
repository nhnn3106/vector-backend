# CODEX.md

## Purpose

This file explains how Codex should create, revise, and maintain documentation throughout this repository, with an emphasis on writing that remains clear during a careful read while still being easy to navigate when someone needs a quick answer.

Documentation should use complete, connected sentences that explain the relationship between ideas instead of breaking every thought into a separate fragment. Concise wording is still valuable, but brevity should never remove context, reasoning, conditions, or consequences that a reader needs in order to understand the subject without guessing.

When editing an existing document, preserve its established structure and terminology unless that structure causes a concrete readability or accuracy problem. Repository-specific conventions take priority over generic preferences because consistency across related documents is usually more useful than applying a theoretically perfect style to one file.

## Writing Style

Write in plain, professional language for technically capable readers who may not already know the project's domain, history, or internal vocabulary. Introduce uncommon terms when they first appear, place examples close to the rule they demonstrate, and explain why a technical choice matters whenever the consequence would otherwise be unclear.

Prefer moderately developed sentences that connect an action with its purpose, constraint, or result. Avoid both extremes: short fragments can make documentation feel abrupt and incomplete, while long sentences containing several unrelated claims can force readers to untangle ideas that should have been separated.

Use paragraphs for explanations, reasoning, and narrative flow, especially when one sentence depends on the sentence before it. Use bullets when readers need to scan a genuine collection of requirements, options, steps, or facts, and make each bullet a complete statement with enough context to stand on its own.

Good:

> The execution service records the exchange acknowledgment before updating the internal order state, which allows recovery jobs to distinguish an accepted order from a request that never reached the exchange.

Too fragmented:

> Record the acknowledgment. Update state. Support recovery. Avoid duplicates.

Too dense:

> The execution service records the acknowledgment and updates state and retries requests and writes audit logs while reconciling exchange data, which helps recovery but also depends on configuration and several other services.

## Information Structure

Organize each document so that the reader encounters context before detail, responsibilities before implementation, and normal behavior before unusual failure cases. A useful technical document often begins with an overview, explains the relevant components and data flow, records important decisions, and then covers operations, failure handling, security, or open questions as needed.

Use headings to represent real levels of information rather than to decorate the page. Most documents should remain within four heading levels, and each heading should name its subject directly enough that a reader can understand the document's outline without reading every paragraph.

```text
# Document Title

## Major Section

### Topic

#### Detailed Topic
```

Avoid vague headings such as `Other Things`, `Miscellaneous Notes`, or `More Information`, because those labels provide no help when readers scan the table of contents or search the repository. Number headings only when the document belongs to a specification, procedure, or another format that genuinely depends on numbered references.

## Paragraphs and Bullets

Use a paragraph when several sentences develop one idea, particularly when the explanation includes motivation, cause and effect, assumptions, or tradeoffs. A paragraph should remain focused on that idea, but it may be long enough to explain the point properly instead of forcing the reader through a sequence of artificial one-line bullets.

Use a bullet list when the items are parallel and independently useful, such as a set of validation rules or configuration options. When bullets need supporting details, nest those details beneath a clearly stated parent and preserve a real parent-child relationship rather than indenting unrelated facts.

For example:

- **Risk validation:** Every order must pass the configured exposure and collateral checks before it reaches the execution engine.
  - The position check compares the proposed position with the account's market-specific limit.
  - The collateral check uses the latest accepted portfolio snapshot and records which snapshot supported the decision.
- **Execution recording:** Every accepted request must retain the exchange acknowledgment and the resulting internal state transition so that recovery remains deterministic.

If a section grows into a long collection of unrelated bullets, divide it into meaningful groups or replace it with a table when each item shares the same attributes. Do not use bullets merely to make prose look shorter, because fragmented formatting can hide the logical relationship between claims.

## Naming Files and Directories

Use lowercase `kebab-case` for documentation filenames unless the surrounding project already follows another documented convention. Choose names that describe the enduring subject of the file, and avoid temporary labels such as `final`, `new`, `latest`, `updated`, `v2`, or `v3` unless formal versioning is part of the repository's design.

Preferred examples:

```text
architecture.md
system-design.md
api-integration.md
risk-management.md
deployment-guide.md
```

Preferred directory names:

```text
docs/
architecture/
research/
design/
api/
deployment/
```

Avoid names such as `System Design Final.md`, `API_document_new_v2.md`, or `RiskManagementDocument.md`, because inconsistent casing and temporary qualifiers make files harder to predict, search, and reference over time.

When the repository defines a specialized convention, follow that convention precisely. Audit reports, for example, use `YYYY-MM-DD-<system>-<audit-scope>.md` as documented in `audits/README.md`, so a general filename preference must not replace the more specific audit rule.

## Preserving Code Identifiers

Documentation must reproduce identifiers exactly as they appear in the relevant code, schema, API, or configuration. Do not silently translate an identifier into a different naming style, because the altered name may no longer be searchable and may refer to a different interface.

```text
TypeScript:
customerRanking
vaultAccountId
getUserPosition()

Python:
customer_ranking
vault_account_id
get_user_position()

Database:
customer_ranking
vault_account_id

Environment variables:
DATABASE_URL
API_KEY
REDIS_HOST
```

If an SDK exposes `vault_account_id`, document that exact identifier rather than changing it to `vaultAccountId`. A different spelling is appropriate only when the text is describing another interface that genuinely uses the other form.

Wrap filenames, paths, functions, classes, environment variables, commands, and endpoints in backticks so readers can distinguish exact technical values from descriptive prose. When referring to a repository file, provide the complete meaningful path, such as `src/services/execution/order-service.ts`, rather than relying on a vague phrase such as “the order service file.”

## Naming Components and Concepts

Choose names that communicate responsibility or behavior, especially for architecture components and process steps. `Order Validation`, `Position Reconciliation`, `Market Data Ingestion`, and `Trade Execution` tell readers what happens, while isolated labels such as `Manager`, `Helper`, `Processor`, or `Module` usually require additional explanation.

Generic suffixes remain acceptable when the surrounding name already establishes a precise responsibility. For example, `Portfolio Service` is clear because `Portfolio` identifies the domain, whereas `Main Service` says almost nothing about ownership or behavior.

Use one canonical name for the same concept across prose, tables, Mermaid diagrams, API descriptions, configuration notes, and issue reports. If the architecture calls a component the `Risk Engine`, do not alternate casually between `Risk Manager`, `Risk Processor`, and `Risk Service` unless those names identify distinct components.

## Tables

Use a table when readers need to compare several items across the same attributes, such as component responsibilities, API endpoints, configuration options, environments, risks, states, or implementation choices. Keep most tables to two or three meaningful columns so they remain readable without horizontal scrolling.

| Component | Responsibility | Dependencies |
| --- | --- | --- |
| Trading API | Accepts authenticated order requests and returns stable request identifiers. | Authentication, Risk Engine |
| Risk Engine | Validates exposure, collateral, and market-specific limits before execution. | Portfolio Service |
| Execution Engine | Submits approved orders and records exchange acknowledgments. | Exchange Gateway, Database |

Do not create a table simply because the content can technically fit into rows and columns. Sequential instructions, causal explanations, and items with highly uneven amounts of detail are usually easier to understand as prose or structured bullets.

Keep individual cells concise enough to compare at a glance, and move complicated explanations below the table when a cell starts to contain several paragraphs. Short columns should contain short values, while longer reasoning belongs under headings such as `Description`, `Behavior`, `Responsibility`, or `Notes`.

## Mermaid Diagrams

Use Mermaid when a visual relationship materially improves the explanation of architecture, service interaction, request flow, deployment topology, data pipelines, sequence behavior, or state transitions. Each diagram should answer one specific question, and its node labels should use short canonical component names that match the surrounding text.

```mermaid
flowchart LR
    Client[Trading Client] -->|Submit order| API[Trading API]
    API -->|Validate request| Risk[Risk Engine]
    Risk -->|Approved order| Execution[Execution Engine]
    Execution -->|REST or WebSocket| Exchange[Exchange Gateway]
    Execution -->|Record result| Database[(Order Database)]
```

Keep edge labels brief, because long sentences and complex punctuation can make diagrams difficult to read and may behave inconsistently across Mermaid renderers. Put detailed conditions beneath the diagram in prose rather than expanding every node and edge into a miniature paragraph.

Consider splitting a diagram when it grows beyond roughly twelve nodes or fifteen connections, although those numbers are readability guidelines rather than technical limits. Divide large diagrams along a meaningful boundary, such as frontend and backend, control plane and data plane, or collection, processing, and storage.

## Code and Command Examples

Use fenced code blocks for commands, configuration, payloads, or multi-line code examples, and identify the language whenever a suitable syntax label exists. Keep examples small enough to illustrate the relevant behavior, but include the surrounding values or imports that a reader needs in order to understand what the example actually does.

```bash
npm run build
npm run test
```

Examples must reflect the current codebase rather than an idealized interface that has not been implemented. If an example intentionally describes a proposal, label it clearly as proposed behavior so readers do not mistake it for a working command or supported API.

## Architecture Documentation

When documenting a system, begin with a short overview that states what the system does, which components matter, and which external dependencies shape its behavior. Follow that overview with component responsibilities, a focused flow diagram when relationships are important, and prose that explains failure handling, state management, security boundaries, or operational constraints.

A practical structure is:

```text
## Architecture

### Overview

### Component Responsibilities

### System Flow

### Important Behavior

### Failure Handling

### Operational Considerations
```

Not every document needs every section, so include only sections that carry useful information. Predictable structure helps readers know where to look, but empty boilerplate weakens the document and obscures the material that matters.

## References and External Sources

When an external fact affects a technical decision, cite the original authoritative source as close as practical to the supported claim. Prefer official documentation, specifications, standards, protocol definitions, SDK references, and vendor documentation over secondary summaries when the primary source is available.

Verify quantitative claims before including them, especially when they affect financial calculations, rate limits, time windows, fees, capacity planning, or security decisions. Record the relevant version or effective date when a value may change over time, because an uncited number can become misleading even when it was once correct.

## Editing Existing Documentation

Before revising an existing document, inspect nearby documentation and the related code so that the change uses established terminology, preserves valid cross-references, and describes behavior that still exists. Do not impose a generic template until you understand the document's audience and its relationship to the rest of the repository.

Preserve frontmatter exactly when the documentation system depends on it, and add metadata only when the framework or repository convention requires that metadata. If a file is renamed, update incoming links and references so the old path does not remain embedded in other documentation.

When code changes architecture, APIs, data models, configuration, deployment, workflows, or user-visible behavior, review the related documentation during the same task. Documentation and implementation should not knowingly describe different systems, even when the mismatch appears small.

## Scannability and Emphasis

Readers should be able to locate the relevant section quickly through descriptive headings, consistent terminology, focused tables, and diagrams that clarify relationships. Once they reach that section, the prose should provide complete explanations rather than forcing them to reconstruct meaning from a series of labels or sentence fragments.

Use bold text sparingly to identify the central concept inside a bullet or short passage, and avoid bolding entire paragraphs. Emphasis should help a reader find meaning during a scan rather than adding visual decoration to every line.

## Recommended Document Shape

Larger technical documents often benefit from the following sequence, although sections should be omitted when they do not contain useful information:

```text
# Title

## Overview

## Context

## Requirements

## Architecture

## Components

## Data Flow

## Important Decisions

## Failure Handling

## Security

## Deployment

## Open Questions

## References
```

This order moves from purpose and constraints toward implementation and operations, which allows readers to understand why a design exists before they encounter its lower-level details.

## Final Documentation Review

Before completing documentation work, read the changed sections as continuous prose rather than checking only formatting. Confirm that the sentences provide enough context, the transitions explain how ideas relate, and the document does not rely on abrupt fragments that leave important reasoning implicit.

Also verify the following points:

- Names remain consistent across prose, diagrams, tables, code examples, and related documents, while exact code identifiers preserve their original spelling.
- Headings describe their content directly, and the hierarchy does not become deeper or more complicated than the subject requires.
- Paragraphs explain connected ideas fully, while bullets are reserved for information that readers genuinely benefit from scanning as a list.
- Tables support comparison without becoming excessively wide, and Mermaid diagrams remain focused enough to answer a specific architectural question.
- Technical terminology is explained when first introduced, repository paths are precise, examples match current behavior, and external claims cite authoritative sources when appropriate.
- The resulting documentation agrees with the implementation and does not present proposed behavior as though it were already available.

## Default Presentation Rule

When the best format is unclear, choose the structure that makes the relationship between ideas easiest to understand. Use a table for repeated comparisons, Mermaid for architecture or interaction, bullets for a genuine hierarchy or checklist, a code block for exact implementation examples, and connected prose for reasoning, context, tradeoffs, and cause-and-effect explanations.

Clarity should come from complete explanations, consistent naming, and purposeful organization rather than from making every sentence as short as possible. Aim for writing that feels natural and substantial, while still separating unrelated ideas before any sentence becomes difficult to follow.
