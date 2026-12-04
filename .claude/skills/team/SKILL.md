---
name: team
description: Run a piece of Tuckaway work through the team roles (product owner, architect, developer, QA) from goal or Linear issue to merged pull request. Use when asked to build a feature or phase "as a team", or invoked as /team with a goal or an issue identifier such as USE-12.
---

# Team workflow

Take the work in the arguments through the four roles in `.claude/agents/`. You are the coordinator: you hand work between roles, check each handover, and keep Linear accurate. Run each role as a subagent with the Agent tool, using the agent type of the same name.

## Steps

1. **Product owner.** If the input is a goal or a phase, ask `product-owner` to turn it into Linear issues with "Done when" lists and a build order. If the input is an existing issue that already has a clear "Done when" list, skip this step.

2. For each issue, in order:

   1. **Architect.** Ask `architect` for a plan when the issue touches the data model, sign-in or tokens, the job queue, fetching, the AI adapter, or adds a dependency. Skip for small changes confined to the interface.
   2. **Developer.** Ask `developer` to implement the issue and open a pull request.
   3. **QA.** Ask `qa` to verify the pull request. Give it the issue identifier and the pull request number only, not the developer's summary, so its view is independent.
   4. **Fix loop.** If QA fails the pull request, send the findings to `developer`, then back to `qa`. After three rounds without a pass, stop and report to the owner.
   5. **Merge.** When QA passes and CI is green, squash-merge the pull request, delete the branch, attach the pull request link to the issue, and move the issue to Done.

3. **Acceptance.** When a batch of issues is merged, ask `product-owner` to check the results against the original goal.

## Rules for the coordinator

- Each subagent starts with no memory of this conversation. Give it the issue identifier, the pull request number where there is one, and anything already decided.
- Run issues that depend on each other one at a time. Independent issues may run in parallel, each in its own worktree.
- Do not do a role's work yourself after delegating it.
- Stop and ask the owner before anything that costs money, makes the repository public, or changes a rule in `CLAUDE.md`.

## Final report

List each issue with its pull request and outcome, what QA found and how it was resolved, and anything left open.
