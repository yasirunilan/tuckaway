---
name: team
description: Run a piece of Tuckaway work through the team roles (product owner, architect, designer, developer, QA) from goal or Linear issue to merged pull request. Use when asked to build a feature or phase "as a team", or invoked as /team with a goal or an issue identifier such as USE-12.
---

# Team workflow

Take the work in the arguments through the five roles in `.claude/agents/`. You are the coordinator: you hand work between roles, check each handover, and keep Linear accurate. Run each role as a subagent with the Agent tool, using the agent type of the same name.

## Steps

1. **Product owner.** If the input is a goal or a phase, ask `product-owner` to turn it into Linear issues with "Done when" lists and a build order. If the input is an existing issue that already has a clear "Done when" list, skip this step.

2. For each issue, in order:

   1. **Architect.** Ask `architect` for a plan when the issue touches the data model, sign-in or tokens, the job queue, fetching, the AI adapter, or adds a dependency. Skip for small changes confined to the interface.
   2. **Designer.** Ask `designer` for screens and a spec when the issue adds or changes a screen or a user-facing flow. Skip for work with no interface. The architect and the designer do not depend on each other, so run them in parallel when an issue needs both.
   3. **Developer.** Ask `developer` to implement the issue and open a pull request, following the plan and the design.
   4. **QA.** Ask `qa` to verify the pull request. Give it the issue identifier and the pull request number only, not the developer's summary, so its view is independent.
   5. **Design review.** For an issue that had a design, ask `designer` to review the built screens against it. Treat blocking findings like a QA failure.
   6. **Fix loop.** If QA or the design review fails the pull request, send the findings to `developer`, then back to the reviewer. After three rounds without a pass, stop and report to the owner.
   7. **Merge.** When QA and any design review pass and CI is green, check that the branch contains the current main: `gh api repos/yasirunilan/tuckaway/compare/main...<head sha> --jq .behind_by` must print `0`. If it prints more, merge main into the branch without force-pushing (for a Dependabot pull request, comment `@dependabot rebase`), wait for CI to pass again, and check again. A pull request that changes only tests or documents may be merged without the current main, as CONTRIBUTING.md, "Merging", says. Then squash-merge the pull request, delete the branch, attach the pull request link to the issue, and move the issue to Done.

3. **Acceptance.** When a batch of issues is merged, ask `product-owner` to check the results against the original goal.

## Rules for the coordinator

- Each subagent starts with no memory of this conversation. Give it the issue identifier, the pull request number where there is one, and anything already decided.
- Run issues that depend on each other one at a time. Independent issues may run in parallel, each in its own worktree.
- Do not do a role's work yourself after delegating it.
- The first time a phase needs screens, have `designer` set up the design system and get the owner's choice on the overall look before any screen is built on it.
- Stop and ask the owner before anything that costs money, makes the repository public, or changes a rule in `CLAUDE.md`.

## Final report

List each issue with its pull request and outcome, what QA found and how it was resolved, and anything left open.
