# Backend documentation

Entry points: **[AGENTS.md](../AGENTS.md)** (policy + agent routing) and **[CLAUDE.md](../CLAUDE.md)** (Claude pointer + git/MR rules).
This folder is the **current, code-verified** reference for `backend/`. The older spec set in [`../../docs/`](../../docs) is kept as background and is graded below.

> Editorial rule (inherited from the v4 spec): **when a document and the code disagree, the code wins.** Implementation status lives in [STATUS.md](STATUS.md), never inside a spec.

## 1. Topology

```mermaid
flowchart TB
    subgraph Entry["Entry points"]
      AG["AGENTS.md<br/>policy · start-here · task route · boundaries"]
      CL["CLAUDE.md<br/>pointer + git/MR rules"]
    end
    subgraph Current["backend/docs — current, code-verified"]
      ST[STATUS.md<br/>built / partial / planned / drift]
      DE[DECISIONS.md<br/>binding decisions D-01…]
      AR[ARCHITECTURE.md<br/>stack · pipeline · scope · auth · domain rules]
      ER[ERD.md<br/>entities · state machines · DB constraints]
      AP[API.md<br/>route → guard/role map]
      DV[DEVELOPMENT.md<br/>setup · commands · tests · migrations]
    end
    subgraph Legacy["../../docs — background, graded below"]
      SP[SPEC.md v4.0]
      PR[Proposals: caretaker, utility allocation]
      HI[Historical: progress, audit, old-docs]
    end
    CL --> AG
    AG --> ST --> DE --> AR & ER & AP & DV
    AG -. "reference only" .-> Legacy
```

## 2. Reading order (matches AGENTS.md §1)

1. Live Asana task → 2. [STATUS](STATUS.md) → 3. [DECISIONS](DECISIONS.md) → 4. this README → 5. spec gate → 6. the doc(s) AGENTS.md §2 routes you to → 7. the code.

## 3. Document catalog — current

| Doc | Answers | Update when |
|---|---|---|
| [STATUS.md](STATUS.md) | What exists? What's planned? Where do docs lie? | you build, descope, or find drift |
| [DECISIONS.md](DECISIONS.md) | What must I not re-litigate? | a decision is made or superseded |
| [ARCHITECTURE.md](ARCHITECTURE.md) | How does a request flow? How is isolation enforced? How do billing/payments/auth behave? | pipeline, guards, scope, auth, domain rules change |
| [ERD.md](ERD.md) | What are the tables, relations, scope classes, state machines, DB-level guarantees? | **any** schema change |
| [API.md](API.md) | Which route needs which guard/role/plan permission? | any controller change |
| [DEVELOPMENT.md](DEVELOPMENT.md) | How do I run, test, migrate, debug? | commands, env, ports change |

## 4. Legacy documents — what to trust

Paths are relative to `backend/docs/`. "Grade" tells you how to treat them.

| Document | Grade | Use it for | Don't use it for |
|---|---|---|---|
| [`../../docs/SPEC.md`](../../docs/SPEC.md) (v4.0) | **Mostly current** background | Rationale behind scope/lease/billing design, security threat model, roadmap phases | Module count, ports, test counts, `admin-settings` status (all drifted — see STATUS.md) |
| [`../../docs/renthub-architecture-dashboard-v4.html`](../../docs/renthub-architecture-dashboard-v4.html) | **Design source** (the schema header cites it) | Original DB/API/gate design | Implementation status (it deliberately holds none) |
| [`../../docs/phase-1-progress.md`](../../docs/phase-1-progress.md) | **Historical** (2026-09-03) | How Phase 1 was verified | Current state — superseded by STATUS.md |
| [`../../docs/renthub-audit.html`](../../docs/renthub-audit.html) | **Historical** audit snapshot | Why v4 corrected v2.1 | Current defects |
| [`../../docs/caretaker-module-spec.md`](../../docs/caretaker-module-spec.md) | **Proposal** Draft v0.1 — *unbuilt* | Intent for caretaker scoping | Anything "as built" (D-10) |
| [`../../docs/PROJECT-OVERVIEW.md`](../../docs/PROJECT-OVERVIEW.md), [`ARCHITECTURE.md`](../../docs/ARCHITECTURE.md), [`DATABASE-DESIGN.md`](../../docs/DATABASE-DESIGN.md), [`ENTITY-DIAGRAM.md`](../../docs/ENTITY-DIAGRAM.md) | **Proposal** Draft v1.0 — caretaker + auto-billing extension | Product context, the worked 3-building scenario, the planned `CaretakerAssignment` design. `ENTITY-DIAGRAM.md` mixes real and planned tables — use [ERD.md](ERD.md) for what exists | Current schema |
| [`../../docs/utility-allocation-spec.md`](../../docs/utility-allocation-spec.md) | **Proposal** Draft v0.1 — *unbuilt* | Allocation-engine intent | Anything "as built" |
| [`../../docs/old-docs/admin-settings-roles-menus-*.md`](../../docs/old-docs) | Historical plans for the config-only slice (D-04) | Why the tables look as they do | Enforcement design (not decided) |
| [`../../docs/old-docs/*-frontend.md`](../../docs/old-docs), `admin-*-gameplan.md`, `menu-access-roles-gameplan.md` | Historical gameplans | Frontend/admin context | Current scope |
| [`../../docs/old-docs/api-implementation-gameplan.md`](../../docs/old-docs/api-implementation-gameplan.md) (2026-03) | Historical | Early endpoint plan | Current routes — use [API.md](API.md) |
| [`../../docs/old-docs/mobile-renthub-gameplan.md`](../../docs/old-docs/mobile-renthub-gameplan.md) | On hold | Mobile ideas | Anything in-scope now |
| [`../../docs/old-docs/renthub-architecture-dashboard-v3.html`](../../docs/old-docs/renthub-architecture-dashboard-v3.html) (v2.1), `code.html` | **Superseded** | Archaeology | Everything |
| [`../README.md`](../README.md) | **Stale** generic "NestJS Auth API" README | — | Setup (use [DEVELOPMENT.md](DEVELOPMENT.md)) |
| [`../AUTHENTICATION_FLOW_EXPLANATION.md`](../AUTHENTICATION_FLOW_EXPLANATION.md) | **Legacy**, auth-only | Token/verification flow walkthrough | Verify against `src/auth` first |
| [`../cursor/rules/folder-structure-rules.md`](../cursor/rules/folder-structure-rules.md) | Naming/layout conventions | DTO/type/file naming | Its `services/` subfolder rule — the codebase keeps services beside the controller |

Nothing in `../../docs/` was moved or deleted; this folder adds to it.

## 5. Maintenance

- **One owner per fact.** Policy → AGENTS.md. Pipeline/scope → ARCHITECTURE. Tables → ERD. Routes → API. State → STATUS. Don't copy a fact into a second file; link it.
- **Same-change rule:** schema → ERD, route → API, decision → DECISIONS (AGENTS.md §6).
- **Don't quote counts** (tests, routes, migrations) in prose that will rot; point to the command that prints them.
- **Diagrams are Mermaid** in fenced blocks so they diff and render in GitHub/GitLab/VS Code. Keep them as curated subsets; the schema is exhaustive.
- Found a doc/code mismatch you can't fix now? Add a row to STATUS.md → *Known drift*.
- Legacy proposals: when one is approved and built, move its facts into the current docs, mark the legacy file *Implemented → see …*, and update STATUS.md and D-10.
