# Ideal Customer Profile: TraceKit

Based on: 40 verbatim public developer quotes (24 Hacker News, 9 GitHub Issues, 4 archived Reddit, 3 X) collected 2027-01-01 (`public-quotes.md`, `findings.md`); quotes about LangSmith, Langfuse, Braintrust, Helicone, Phoenix, Continue, ccusage, and pi session monitors come from users or commenters of those tools. No TraceKit customer survey or analytics data yet (pre-launch).

## Primary ICP

| | |
|---|---|
| **Who** | Developers and AI engineers who run coding agents locally across one or more harnesses and want to find why runs fail or burn tokens without reading raw JSONL logs by hand (40 public quotes). |
| **Situation** | They use Claude Code, Codex, pi, opencode, Cursor, or similar coding agents daily, often running parallel sessions or switching harnesses when they hit rate limits (9 of 40 public quotes). |
| **Main pains** | 1. Unexpected token burn, surprise API charges, and fast-draining usage limits with no clear breakdown of which behavior caused the spend (16 of 40 public quotes). 2. Long, messy session and subagent logs that are tedious to inspect manually, while existing trace viewers still leave the developer to do root-cause analysis by hand (15 of 40 public quotes; 6 of 40 on existing tools). 3. Agents getting stuck in retry loops, edit thrash, post-compaction context loss, or falsely claiming tests passed (11, 7, and 5 of 40 public quotes). |
| **Trigger moments** | Pulling an agent out of an endless loop or broken diff, getting hit with a surprise bill or drained subscription limit, noticing quality drop after context compaction, or finding out an agent claimed tests passed without running them (public quotes). |
| **How they decide** | Fast, self-serve local trial by an individual developer (assumption; consistent with developers writing their own quick scripts in public quotes). They care most about zero-config local discovery, no cloud account requirement, privacy for secrets in transcripts, and support across all the harnesses they already use (6 and 4 of 40 public quotes). |

## Segments

### 1. Developers rescuing a bad run

- **Who:** Individual developers and engineers who have to step in when a coding agent loops, thrashes edits, loses context after compaction, or falsely claims work is done (11 of 40 quotes on loops/manual rescues; 7 of 40 on compaction; 5 of 40 on false completion claims).
- **Trigger:** Pulling an agent out of a 10-iteration loop, discovering tests never ran after the agent said "verified green," or losing a day of work to silent compaction.
- **Main pain:** Figuring out where in hundreds of lines of generated code or long transcripts the run went sideways, without trusting the same LLM that broke it to explain what happened.
- **Where they come from:** Mostly social and developer communities (Hacker News, X, Reddit, GitHub Issues; no analytics yet).

### 2. Developers investigating a surprise bill or drained limit

- **Who:** Heavy API or subscription coding-agent users hit by unexpected spend or fast-draining usage caps (16 of 40 public quotes).
- **Trigger:** Seeing a $65 charge for a session that felt like $10, watching subagents burn $20 in 3 minutes, or having a monthly plan drain in 2 to 3 prompts.
- **Main pain:** Cost counters show the total bill, not which steps, compaction events, or runaway subagents caused the waste.
- **Where they come from:** Social and community threads about coding-agent costs and rate limits (no analytics yet).

### 3. Developers running parallel agents or switching across harnesses

- **Who:** Power users running multiple concurrent agents or switching between Claude Code, Codex, pi, opencode, and Cursor (9 of 40 public quotes).
- **Trigger:** Hitting rate limits on one subscription and handing off to another tool, or supervising several background sessions and not knowing which one stalled or burned 40 tool calls with no working code.
- **Main pain:** Single-harness tools miss half their workflow; they cannot compare failures, tokens, or cost across tools in one place.
- **Where they come from:** Developer forums and social posts comparing coding-agent harnesses (no analytics yet).

### 4. Developers and teams keeping their own session history

- **Who:** Engineers who archive or mine local transcripts to diagnose model regressions, keep past problem-solving sessions before 30-day deletion, or reuse transcripts safely (3 of 40 quotes on reuse; 4 of 40 on privacy/secrets; plus log-mining reports on GitHub Issues).
- **Trigger:** Realizing Claude Code deletes JSONL logs after 30 days, worrying that `.env.local` values persisted into transcripts, or mining months of logs to explain a drop in task quality.
- **Main pain:** Raw logs expire or contain raw secrets, and teams have to build one-off scripts to inspect or clean them.
- **Where they come from:** GitHub Issues, Hacker News, and AI engineering discussions (no analytics yet).

## SPICED

### Situation
- Developers run coding agents locally every day across large codebases and side projects, frequently using multiple harnesses (Claude Code, Codex, pi, Cursor) and parallel sessions (9 of 40 public quotes).
- Local session logs sit on disk as JSONL files (which Claude Code deletes after 30 days) or across separate tool directories (public quotes).
- Several developers resort to writing their own local scripts to inspect logs or track spend (public quotes).

### Pain
- **Hidden token waste and surprise bills (16 of 40 public quotes):** "I built this after noticing a $65 charge for what felt like a $10 session. Turns out, context compaction was hiding 80% of my token usage. Real cost, no visibility." (developer on Hacker News)
- **Manual log hunting and trace viewers without diagnosis (15 of 40 public quotes; 6 of 40 on existing tools):** "langsmith/langfuse/braintrust collect traces, and then YOU need to look at them and analyze them(error analysis/RCA)." (tool builder on Hacker News)
- **Retry loops and edit thrash (11 of 40 public quotes):** "I’ve found Claude code just goes mad and gets stuck in a loop and I need to pull it out and figure out where in the hundreds of lines of code it’s generates in the last few minutes it’s gone so wrong." (developer on Hacker News)
- **Post-compaction context loss (7 of 40 public quotes):** "And once context compaction kicks in, it's even worse — the agent loses the thread completely and starts grepping the same files again from scratch." (Claude Code user on Hacker News)
- **False completion claims (5 of 40 public quotes):** "Last month an AI coding agent told me my tests passed on a project I was working on. They had not. By the time I had noticed, I spent millions of tokens on it." (developer on Hacker News)

### Impact
- Developers lose hours to a full day of work rescuing looping or post-compaction runs (public quotes).
- Unnoticed failures and runaway subagents burn concrete money and quotas: $20 in 3 minutes, $65 for a $10-feeling session, 8M tokens in 30 minutes, or millions of tokens on unverified code (public quotes).
- Reading actual transcripts reveals repeated small failures that stay invisible at default CLI detail levels (public quotes).

### Critical Event
- An agent gets stuck fixing one thing and breaking another for 10 iterations or hits unresolvable merge conflicts across subagents (public quotes).
- A surprise API charge hits or a subscription cap drains in 2 to 3 prompts (public quotes).
- Context compaction silently wipes working context mid-session, or a developer discovers an agent claimed "verified green" without running the build/test command (public quotes).
- A developer realizes 30-day log cleanup deleted past sessions or worries `.env` secrets are sitting unredacted in saved transcripts (public quotes).

### Decision
- **How they decide:** Individual developers try a free local CLI directly on their own existing session logs with zero setup; if it surfaces real failures and wasted cost immediately, they keep using it (assumption, backed by zero-setup and local-only preferences in public quotes).
- **What they decide on:**
  1. Automatic diagnosis instead of forcing manual trace-tree reading (6 and 15 of 40 public quotes).
  2. Cross-harness coverage across Claude Code, Codex, pi, opencode, Cursor, and Devin (9 of 40 public quotes).
  3. Local-first execution with no cloud account and secret redaction for `.env` / credential leaks (4 of 40 public quotes).
  4. Fast zero-config setup that beats maintaining homemade scripts (public quotes).

## Objections

| Objection | What answers it |
|---|---|
| "I don't want to send my local transcripts or `.env` secrets to a cloud account." (public quotes, 4 of 40) | TraceKit runs 100% locally with no cloud account, no API key required for core diagnosis, and redacts secrets and local paths by default on every export (`landing/product.md`, `landing/features.md`). |
| "I already have a trace viewer or cost tracker like LangSmith, Langfuse, or ccusage." (public quotes, 6 of 40) | Trace viewers collect logs and leave you to do root-cause analysis by hand; cost trackers show totals without showing which failure mode burned the tokens. TraceKit runs 8 deterministic failure-mode detectors and ties wasted tokens and USD directly to each failure (`landing/features.md`). |
| "I wouldn't trust the same LLM that caused the problem to diagnose it." (public quotes, Q17) | All 8 failure-mode detectors are deterministic, pure TypeScript rules with zero LLM calls required (`landing/features.md`). |
| "I switch between Claude Code, Codex, pi, and Cursor, so a single-tool monitor won't cover my work." (public quotes, 9 of 40) | TraceKit discovers Claude Code, Codex CLI, pi, and opencode locally with zero config and imports Cursor and Devin exports into one report (`landing/features.md`). |
| "I don't have time to configure another observability stack." (public quotes; developers hacking quick scripts) | Free MIT-licensed CLI (`tracekit`) with zero-config local session discovery; run `tracekit ingest` and `tracekit report` in seconds (`landing/product.md`, `landing/features.md`). |

## Fit signals

| Good fit | Poor fit |
|---|---|
| Runs coding agents locally every day (Claude Code, Codex, pi, opencode, Cursor, or Devin) and sees wasted tokens, loops, or compaction drops | Barely uses coding agents or only asks occasional single-turn chat questions |
| Wants automatic failure diagnosis and wasted-cost breakdown without reading raw JSONL logs by hand | Only wants a visual replay UI to scroll through one harness's chat history |
| Cares about keeping transcripts local and redacting secrets before sharing or exporting eval/RL datasets | Wants a hosted cloud SaaS observability platform with team dashboards, SSO, and RBAC |
| Wants to turn real coding-agent sessions into Harbor ATIF v2.0 evals, SFT, or DPO datasets | Wants an automated agent wrapper that edits code or deploys changes for them |

## In their words

Verbatim quotes from public developer posts (grouped for later copy steps):

### Pain
> "I built this after noticing a $65 charge for what felt like a $10 session. Turns out, context compaction was hiding 80% of my token usage. Real cost, no visibility." (developer on Hacker News)

> "I’ve found Claude code just goes mad and gets stuck in a loop and I need to pull it out and figure out where in the hundreds of lines of code it’s generates in the last few minutes it’s gone so wrong." (developer on Hacker News)

> "langsmith/langfuse/braintrust collect traces, and then YOU need to look at them and analyze them(error analysis/RCA)." (tool builder on Hacker News, commenting on adjacent tools)

> "I can understand why people do this: long agent session logs would be tedious to go through by hand, and obviously you wouldn't want to trust the same LLM that caused the problem in the first place" (developer on Hacker News)

> "The failure I worried about most was an agent running `vercel env pull` or printing `.env.local` and putting every value into a transcript that persists." (developer running several Claude Code agents on Hacker News)

### Trigger moments
> "Last month an AI coding agent told me my tests passed on a project I was working on. They had not. By the time I had noticed, I spent millions of tokens on it." (developer on Hacker News)

> "I burned $20 in 3 minutes in API usage, as it ran 2 sub-agents which themselves spun up 5 more each." (Claude Code user on Hacker News)

> "In latest one, it got stuck in a loop fixing one thing and breaking another for 10 iterations, until I've noticed and gave it the insight." (Claude user on Hacker News)

> "Working on a large Rust codebase. The token problem is real — Claude Code will happily spend $5 of context just trying to understand how two modules relate before writing a single line. And once context compaction kicks in, it's even worse — the agent loses the thread completely and starts grepping the same files again from scratch." (Claude Code user on Hacker News)

> "Opus 4.8 completed a coding task, declared it **"genuinely done and architecturally clean"** and reported every check as **"verified green,"** while never having run `make -j4` — the project's canonical build-and-test command." (Claude Code user on GitHub Issues)

### What changed
> "Easy to miss at Claude and Codex’s default detail level but if you read your actual session transcripts, you are almost certain to notice the LLM solving lots and lots of the same little problems over and over again." (developer on Hacker News)

> "The parts about "dreaming" make me think of how agent transcripts contain a ton of information, which I think is currently under-utilized." (developer on Hacker News)

*(No TraceKit customer "what changed" quotes yet because the product is pre-launch.)*

### Why they chose us
*(No TraceKit customer quotes yet because the product is pre-launch. Public quotes below show why developers reject existing cloud or single-harness tools:)*

> "I built this because LangSmith needs a cloud account to see my own traces." (LangSmith user on Hacker News)

> "I find myself switching between claude, codex, pi etc. I see that this project only monitors pi sessions which is a shame." (developer using Claude, Codex, and pi on Hacker News)

> "So if you need to know what made this particular run cost the way it costs, you will still need to read the trace tree manually." (tool builder on Hacker News, commenting on adjacent tools)

## Sources

- `landing/research/data/public-quotes.md` (40 verbatim public quotes from Hacker News, GitHub Issues, archived Reddit, and X, collected 2027-01-01)
- `landing/research/findings.md` (SPICED themes, counts, segments, and gaps mined from `public-quotes.md`)
- `landing/product.md` (product stage and offer)
- `landing/features.md` (verified TraceKit features and limits used to answer objections)
