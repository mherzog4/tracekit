# TraceKit research findings

## Based on

40 public quotes: 24 from Hacker News, 9 from GitHub Issues, 3 from X, 4 from Reddit. See public-quotes.md for verbatim excerpts, links, and dates. These are public discussions, not TraceKit customer interviews. Most are first-hand user experiences; some come from people who built tools to solve their own problems.


## Numbers

No survey or analytics yet; counts below are quote counts across 40 public quotes.

## Themes

A quote can belong to more than one theme. Each theme counts a given quote at most once.

| Theme | SPICED | Count | Strongest quote |
|---|---|---|---|
| Wasted tokens, cost, and usage limits | Impact | 16 of 40 quotes | Q2: "I built this after noticing a $65 charge for what felt like a $10 session. Turns out, context compaction was hiding 80% of my token usage. Real cost, no visibility." |
| Poor visibility into sessions and subagents | Pain | 15 of 40 quotes | Q17: "I can understand why people do this: long agent session logs would be tedious to go through by hand, and obviously you wouldn't want to trust the same LLM that caused the problem in the first place" |
| Retry loops, repeated edits, and manual intervention | Pain | 11 of 40 quotes | Q5: "I’ve found Claude code just goes mad and gets stuck in a loop and I need to pull it out and figure out where in the hundreds of lines of code it’s generates in the last few minutes it’s gone so wrong." |
| Multiple harnesses and parallel agents | Situation | 9 of 40 quotes | Q14: "I use multiple AI tools for work and also my side projects, and the annoying part was to track my costs and token usage across tools." |
| Lost context after compaction | Critical Event | 7 of 40 quotes | Q3: "Working on a large Rust codebase. The token problem is real — Claude Code will happily spend $5 of context just trying to understand how two modules relate before writing a single line. And once context compaction kicks in, it's even worse — the agent loses the thread completely and starts grepping the same files again from scratch." |
| Limits or use of existing monitoring tools | Decision | 6 of 40 quotes | Q23: "langsmith/langfuse/braintrust collect traces, and then YOU need to look at them and analyze them(error analysis/RCA)." |
| False completion claims and failed verification | Impact | 5 of 40 quotes | Q15: "Last month an AI coding agent told me my tests passed on a project I was working on. They had not. By the time I had noticed, I spent millions of tokens on it." |
| Privacy, secrets, and local data | Decision | 4 of 40 quotes | Q20: "The failure I worried about most was an agent running `vercel env pull` or printing `.env.local` and putting every value into a transcript that persists." |
| Reuse of past sessions for evals or improvements | Situation | 3 of 40 quotes | Q19: "The parts about "dreaming" make me think of how agent transcripts contain a ton of information, which I think is currently under-utilized." |

### Implications for the landing page

- **Wasted tokens, cost, and usage limits:** Put wasted tokens and dollars in the first screen, tied to the steps that consumed them.
- **Poor visibility into sessions and subagents:** Lead with an automatic diagnosis, then link to the underlying steps for readers who want evidence.
- **Retry loops, repeated edits, and manual intervention:** Show a real loop and the exact steps where the agent repeated itself.
- **Multiple harnesses and parallel agents:** Show supported harnesses together and emphasize one report across all of them.
- **Lost context after compaction:** Include a compaction example that shows what the agent did before and after losing context.
- **Limits or use of existing monitoring tools:** Explain how TraceKit differs from cost trackers and trace viewers.
- **False completion claims and failed verification:** Show whether the agent actually ran tests after its last edit.
- **Privacy, secrets, and local data:** Put local processing, no account, and default export redaction next to the command.
- **Reuse of past sessions for evals or improvements:** Present eval and training exports after the main debugging use case.

## Segments we see

1. **Developers pulled into rescuing a bad run.** Trigger: an agent loops, repeats edits, forgets instructions after compaction, or falsely says it is done. They stop the agent, re-explain the task, or inspect the code themselves. They want to know where the run went wrong. Evidence: Q5, Q4, Q15.
2. **Developers investigating an unexpected bill or exhausted usage limit.** Trigger: a surprisingly large charge, a drained plan, or an unattended subagent consuming tokens overnight. Cost trackers tell some of them how much they spent, but they also want to know which behavior caused it. Evidence: Q2, Q11, Q13.
3. **Developers running several agents or switching between harnesses.** Trigger: parallel sessions need supervision, or usage limits force a handoff from one coding agent to another. They want a single view across tools and providers. Evidence: Q18, Q21, Q10.
4. **Developers and teams who keep their own session history.** Trigger: they want to explain a drop in agent quality, preserve old sessions, or reuse transcripts without leaking secrets. They read logs manually or write their own scripts. Evidence: Q25, Q9, Q19, Q20.

## Surprises and gaps

- Several developers built their own scripts or tools after a failure. TraceKit competes with these homemade workarounds as well as with existing products. The page should show that TraceKit finds local sessions without setup.
- False completion claims are distinct from endless loops. An agent can finish and still leave the developer unsure whether tests ran. Show recorded test commands and results.
- Some waste is less obvious than a repeated shell command. One developer attributed most of their wasted tokens to prompt cache misses after long pauses (Q36). Do not imply that every source of waste is a retry loop.
- Only a small number of quotes mention turning transcripts into evals, benchmarks, or training data. This curated sample focused on debugging and cost, so that does not prove demand is low.
- Privacy comments mostly concern secrets entering transcripts or the need for a cloud account. There is little direct feedback about redaction quality or specific export formats, including ATIF.
- No TraceKit customer interviews, survey responses, or conversion data are included. Counts reflect this curated selection and the searches used; they are not estimates of how common each problem is among all developers.
- Reddit coverage is limited to previously archived comments because live Reddit was not readable in this check. G2 and Capterra were not fetched. Current X results included many promotional posts.
- A few quotes come from people discussing adjacent tools; where the excerpt does not establish that the author used that tool, public-quotes.md says so.
