# Competitor brief: TraceKit

Based on: live homepages, pricing pages, GitHub metadata, and READMEs for LangSmith, Langfuse, Braintrust, ccusage, and AgentsView read on 2027-01-01; Step 2 research (`landing/research/icp.md`, `landing/research/findings.md`, 40 public quotes); plus new Hacker News and GitHub Issues feedback (`competitor-reviews.md`). G2, Capterra, and Reddit were not fetched.

## The alternatives

| Alternative | Type | What customers say about it |
|---|---|---|
| LangSmith | Tool | Strong for production tracing, but requires a cloud account for free traces and gets expensive quickly (Step 2 Q22-Q24; 4 new HN comments). |
| Langfuse | Tool | Broad open-source platform that can be self-hosted, but requires platform setup/instrumentation and still leaves coding-agent RCA work (Step 2 Q23; 5 new HN/GitHub comments). |
| Braintrust | Tool | Well-rated for team evals, but Loop/Patterns use metered credits and require sending traces to a platform (Step 2 Q23; 3 new HN comments). |
| ccusage | Tool | Fast, popular local CLI for token and cost totals across ~20 agents, but does not cluster failure modes (Step 2 Q13, Q40; 4 new HN/GitHub comments). |
| AgentsView | Tool | Broadest local coding-agent session archive (60+ formats, single Go binary), focused on search and replay rather than wasted-cost failure clusters and redacted ATIF/eval/RL exports (5 new HN/GitHub comments). |
| Doing it themselves | Reading raw JSONL logs / homemade scripts | Tedious by hand, costs hours to a full day after a bad run, and risks leaking `.env` secrets when sharing logs (ICP). |
| Doing nothing | Ignoring logs | Hidden spend ($65 for a $10-feeling session, $20 in 3 minutes), false "tests passed" claims, and 30-day log deletion (ICP). |

## LangSmith

Based on: https://www.langchain.com/langsmith (redirects to https://www.langchain.com/langsmith/observability), https://www.langchain.com/pricing (read 2027-01-01); Step 2 Q22-Q24; 4 new HN comments. G2, Capterra, and Reddit not fetched.

- **Promise:** "LangSmith Observability: AI Agent Observability Platform" / "Know what your agents are really doing". Aimed at engineering teams building and running production LLM applications and agents. Main claim: category and visibility.
- **Offer:** Developer: $0/seat/mo then pay-as-you-go (1 seat, up to 5k base traces/mo, 14-day retention). Plus: $39/seat/mo then pay-as-you-go (up to 10k base traces/mo, unlimited additional seats, Agent Server and Engine). Enterprise: not shown (contact sales; self-hosted/hybrid, SSO, ABAC, RBAC). Guarantee: not shown. Catches: base trace retention is 14 days (180 days costs extra); Engine costs 1 LSU = $1 (roughly 7 to 45 LSUs per run).
- **Proof:** "Helping top teams ship great agents" with customer logos (Vanta, Harvey, Expedia, Workday, Nvidia, Uber) and SmithDB performance multipliers.
- **Customers love:** Production visibility and tracing for apps (1 new HN comment).
- **Customers hate:** Gets expensive quickly; requires a cloud account to see own traces; leaves error analysis/RCA to the developer (Step 2 Q22-Q24; 1 new HN comment).
- **Why they switch away:** Wanted a 100% open-source, self-hostable error-tracking tool or local trace viewing without a cloud account (2 new HN comments; Step 2 Q22).
- **Their real strength:** Production tracing, real-time monitoring, and alerting at scale for teams. Do not claim TraceKit replaces production observability.

> "I built this because LangSmith needs a cloud account to see my own traces." (developer, Hacker News, 2026-05-08)

> "LangSmith’s prompt engineering workflow is okay-ish but a lot of work and gets quite expensive quite fast, and only works for a specific set of prompts (ie one-turn prompts, multi-turn never works)." (developer, Hacker News, 2025-12-27)

## Langfuse

Based on: https://langfuse.com, https://langfuse.com/pricing, https://github.com/langfuse/langfuse (read 2027-01-01); Step 2 Q23; 5 new HN/GitHub comments. G2, Capterra, and Reddit not fetched.

- **Promise:** "Open Source Agent Evals & Observability" / "Every AI call. One platform." Aimed at companies and AI engineering teams. Main claim: category and breadth.
- **Offer:** Hobby: free, no credit card (50k units/mo, 30-day data access, 2 users). Core: $29/mo (100k units, then $8/100k units, 90-day access, unlimited users). Pro: $199/mo (100k units + usage, 3 years data access; optional Teams Add-on $300/mo for SSO/RBAC). Enterprise: $2,499/mo. Self-hosting is free via Docker Compose. Guarantee: not shown. Catches: every trace, observation, score, and facet counts as a billable unit.
- **Proof:** "Used by 21 of the Fortune 50", "110B+ observations/month", "100,000+ engineers building on Langfuse", and 39,284 GitHub stars (2027-01-01).
- **Customers love:** Cleaner experience than Phoenix; broad open-source observability platform (2 new HN comments).
- **Customers hate:** Trace cost only visible after clicking into trace detail view; metadata filter bugs; requires platform setup and manual error analysis (2 new GitHub issues; Step 2 Q23).
- **Why they switch away:** Wanted lighter-weight, focused error tracking (1 new HN comment).
- **Their real strength:** Broad open-source platform that teams can self-host, combining tracing, evals, prompts, datasets, and a gateway. Do not claim TraceKit is the only open-source or self-hosted option.

> "The actual trace cost only becomes visible after clicking into the trace detail view, where the aggregated total (Σ) is displayed correctly." (developer, GitHub Issues, 2026-08-13)

> "I wasnt satisfied with what langfuse, langsmith are offering. So I built 100% opensource, self hostable, tool with ERROR tracking." (developer, Hacker News, 2026-08-28)

## Braintrust

Based on: https://www.braintrust.dev, https://www.braintrust.dev/pricing (read 2027-01-01); Step 2 Q23; 3 new HN comments. G2, Capterra, and Reddit not fetched.

- **Promise:** "The observability agent" / "Find issues and opportunities in your agent traces and app logs. Turn those patterns into evals to test your fix before you ship." Aimed at AI teams across engineering and product. Main claim: outcome.
- **Offer:** Starter: $0/mo, no credit card (10 credits then $1/credit, 1 GB processed then $4/GB, 10k scores then $2.50/1k, 14-day retention, unlimited users). Pro: $249/mo (100 credits, 5 GB, 50k scores, 30-day retention). Enterprise: not shown (contact sales; custom retention, on-prem or hosted). Guarantee: not shown. Catches: Loop and Patterns consume metered Braintrust credits even when bringing your own model key.
- **Proof:** "Trusted by the best AI teams", customer videos/stories, SOC 2 Type II, GDPR, HIPAA, SSO/RBAC.
- **Customers love:** Easy, strong team evaluation workflows (2 new HN comments).
- **Customers hate:** Collects traces and still leaves error analysis/RCA to you unless paying for metered analysis (Step 2 Q23).
- **Why they switch away:** One developer noted they would build the same functionality themselves next time (1 new HN comment).
- **Their real strength:** Team evaluation workflows, from datasets and experiments to scoring and release gating. Do not claim TraceKit invented turning traces into evals.

> "Braintrust makes this pretty easy, but If I was to do it again I would vibecode the same functionality." (developer, Hacker News, 2026-03-17)

> "langsmith/langfuse/braintrust collect traces, and then YOU need to look at them and analyze them(error analysis/RCA)." (developer, Hacker News, 2026-04-14)

## ccusage

Based on: https://ccusage.com, https://github.com/ccusage/ccusage, `apps/ccusage/README.md` (read 2027-01-01); Step 2 Q13, Q40; 4 new HN/GitHub comments.

- **Promise:** "ccusage Coding (Agent) CLI Usage Analysis" / "A fast local CLI for tracking tokens and estimated costs across Claude Code, Codex, OpenCode, Amp, Droid...". Aimed at developers tracking coding-agent token usage and spend. Main claim: category and local use.
- **Offer:** Free, MIT licensed, sponsor-supported (`npx ccusage@latest`). No paid plan. Catches: dollars are estimates from token counts; official releases send at most one daily telemetry ping (opt-out supported; README says no agent log content is sent).
- **Proof:** Breadth of ~20 supported coding-agent CLIs, sponsor logos, npm download badges, and 20,132 GitHub stars (2027-01-01).
- **Customers love:** Fast, useful, zero-config local spend tracking (1 new HN comment; Step 2 Q13).
- **Customers hate:** Session aggregation edge cases and missed sub-task tokens; shows spend totals without explaining which agent failure caused the waste (2 new GitHub issues).
- **Why they switch away:** Built additional tooling on top to get deeper analysis (1 new HN comment).
- **Their real strength:** Fast, familiar, zero-config local cost reporting across ~20 coding-agent CLIs. Do not compete on being the simplest spend counter.

> "But it seems that the `ccusage` did not capture tokens used by these sub-tasks (only 69k reported for the block):" (developer, GitHub Issues, 2025-07-17)

> "ccusage for codex tells me the medium feature I prompted in codex, with a $200 subscription, running for 72 hours and still not delivering full result would have cost ~ $2200 at API rates." (ccusage user, Hacker News, 2026-06-04)

## AgentsView

Based on: https://www.agentsview.io/, https://github.com/kenn-io/agentsview and README (read 2027-01-01); 5 new HN/GitHub comments.

- **Promise:** "See what your AI coding agents did, and what it cost." / "AgentsView brings your AI coding sessions into one searchable archive. Browse recorded conversations from more than 60 agent formats, compare activity and costs, and reuse lessons from past work." Aimed at developers wanting a searchable local archive of coding sessions. Main claim: outcome.
- **Offer:** Free, MIT licensed; single Go binary with desktop app, web UI, and CLI; no account required. Catches: optional Postgres/ClickHouse, generated insights, GitHub publishing, or hosted sync can send data off-machine.
- **Proof:** "60+ agent formats parsed", "1 binary, zero accounts", "Local-first · MIT · Single Go binary", and 6,852 GitHub stars (2027-01-01).
- **Customers love:** Powerful local visualizations and conversation inspection across tool calls (3 new HN comments).
- **Customers hate:** Deleting a conversation in Claude/Codex removes it from AgentsView's search and usage history (1 new GitHub issue).
- **Why they switch away:** None observed in this sample.
- **Their real strength:** Broadest local session archive and search experience (60+ formats) with health scores and non-LLM error/retry tracking. Do not claim TraceKit alone is local, multi-agent, or able to inspect sessions without a model.

> "It reads your local conversation files and provides a ton of visualizations as well as the ability to dig into each conversation and see all the tool calls/etc. It's incredibly powerful." (developer, Hacker News, 2026-08-19)

> "I still want that history after I clean up conversations in Codex, Claude, or another agent. Right now, deleting a conversation there also makes it disappear from AgentsView's search and usage history." (developer, GitHub Issues, 2026-08-19)

## Doing it themselves

- **What they do:** Read raw JSONL transcripts by hand or write one-off local scripts after a bad coding-agent run (ICP).
- **What it costs:** Hours to a full day of developer time ("a good day of work and two resets", Q8; 364 grep calls over 50 minutes pieced together by hand, Q33; 4 hours combing through logs in one HN report), plus the risk of leaking `.env.local` secrets when sharing transcripts (Q20). Assumption: 4 hours per investigation twice a month at $100/hr equals $800/mo in time, plus ongoing script maintenance when harness formats change (assumption).
- **Why they stick with it:** Zero upfront setup, no cloud account, and distrust of sending local logs to third-party platforms (ICP).

## Doing nothing

- **What it costs:** Repeat wasted spend ($65 for a session that felt like $10, Q2; $20 in 3 minutes from runaway subagents, Q11; 8M tokens in 30 minutes with broken code, Q12), agents falsely claiming tests passed (Q15), 10-iteration loops before noticing (Q6), and Claude Code deleting JSONL logs after 30 days (Q9). Note: TraceKit analyzes recorded sessions after the fact and does not block a running agent mid-turn.
- **Why they don't change:** Existing observability platforms feel too heavy to wire up for local CLI coding agents, and raw logs are too tedious to read manually (ICP).

## What everyone already claims

- See token usage and costs (all 5)
- Inspect agent traces or sessions step by step (LangSmith, Langfuse, Braintrust, AgentsView)
- Work across multiple frameworks or coding agents (all 5)
- Automatically surface issues or patterns (LangSmith Insights, Langfuse Topics/Halo, Braintrust Patterns, AgentsView health scores)
- Turn traces into evals or datasets (LangSmith, Langfuse, Braintrust)
- Keep data under your control / local or self-hosted option (all 5 in some form)
- Open source (Langfuse, ccusage, AgentsView) and free start (all 5)

## Gaps

| Gap | Evidence | Does the product close it? |
|---|---|---|
| Deterministic coding-agent failure-mode clustering without platform setup or AI calls | 3 cloud platforms (LangSmith, Langfuse, Braintrust) require platform ingestion and use metered/LLM analysis; Q23 names all 3 on manual RCA; Q17 distrusts the same LLM diagnosing itself | Yes: 8 pure TypeScript failure-mode detectors run locally on existing sessions with zero LLM calls (`landing/features.md`). Note: LangSmith/Langfuse/Braintrust now advertise automated analysis, and AgentsView inspects local errors/retries without AI, so stay specific to TraceKit's 8 deterministic rules. |
| Wasted tokens and dollars attributed by named failure mode | Step 2 Q2, Q11, Q24, Q36; Langfuse issue 16077; ccusage issues 313 and 560; none of the 5 pages read describe totaling wasted tokens and USD by named coding-agent failure mode (thin across 3+ competitors, strong in ICP) | Yes: `tracekit report` totals wasted tokens and known/unknown USD by failure mode, harness, and model (`landing/features.md`). |
| Local zero-account analysis plus redacted eval/ATIF/SFT/DPO exports | Cloud platforms require accounts/ingestion; ccusage exports usage JSON and AgentsView exports HTML/Markdown on pages read; Q20 highlights `.env.local` leak fear (product/docs difference, thin demand in Step 2: 3 of 40 quotes) | Yes: `tracekit export` writes redacted ATIF v2.0, evals, Harbor tasks, SFT, and DPO with `--check-redaction` (`landing/features.md`). Do not promise 100% perfect redaction. |

## The sentence

> Better than reading raw agent logs by hand because it automatically clusters 8 coding-agent failure modes by wasted tokens and dollars locally, with zero cloud account or AI calls.

Sameness test: Passed on provability, substance, giving something up (gives up cloud team dashboards, production alerting, and 60+ format session archiving), and plain English. On uniqueness, none of the 5 competitors' pages read combine 8 deterministic coding-agent failure-mode detectors with wasted token/dollar clustering locally and zero cloud account or AI calls (though AgentsView also inspects local logs without AI calls, and cloud platforms offer AI-assisted pattern discovery, so later copy should stay concrete about the 8 named failure modes and wasted-cost breakdown).

Proof needed: Real `tracekit report` output showing the named failure modes with wasted tokens and dollars, a quick local zero-config run demo, and the pure TypeScript detector code and 249-test suite.

## Sources

- https://www.langchain.com/langsmith (read 2027-01-01)
- https://www.langchain.com/pricing (read 2027-01-01)
- https://langfuse.com (read 2027-01-01)
- https://langfuse.com/pricing (read 2027-01-01)
- https://github.com/langfuse/langfuse (read 2027-01-01)
- https://www.braintrust.dev (read 2027-01-01)
- https://www.braintrust.dev/pricing (read 2027-01-01)
- https://ccusage.com (read 2027-01-01)
- https://github.com/ccusage/ccusage (read 2027-01-01)
- https://www.agentsview.io/ (read 2027-01-01)
- https://github.com/kenn-io/agentsview (read 2027-01-01)
- `landing/research/icp.md`, `landing/research/findings.md`, `landing/features.md` (read 2027-01-01)
- Hacker News and GitHub Issues comments logged in `competitor-reviews.md` (collected 2027-01-01)
