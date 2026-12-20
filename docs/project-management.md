# Project management

FormScript tracks its work in GitHub Issues. Every item moves through the same stages, from a loose
idea to a tested change merged into `beta`.

## The flow

```
Idea ──► Ready ──► In progress ──► Testing ──► Done
         (feature,    (branch off     (PR open     (merged into
          then tasks)  beta)           into beta)   beta, closed)
```

| Stage       | Label                | What it means                                         | Who moves it                   |
| ----------- | -------------------- | ----------------------------------------------------- | ------------------------------ |
| Idea        | `stage: idea`        | Captured, not committed to. May never be built.       | Whoever files it               |
| Ready       | `stage: ready`       | Has an outcome, acceptance criteria and a test plan.  | Whoever shapes it              |
| In progress | `stage: in progress` | Being built on a branch off `beta`.                   | Automatic for a draft PR       |
| Testing     | `stage: testing`     | A PR is open and ready for review. Run its test plan. | Automatic when the PR is ready |
| Done        | closed               | Merged into `beta`.                                   | Automatic when the PR merges   |

An item has exactly one `stage:` label while it is open. `blocked` and `paused` sit beside the stage
label to explain why something is not moving. Say what it is waiting on in a comment.

## Three kinds of issue

Open each one from **New issue** and pick its template.

- **Idea** (`type: idea`) is a sentence or two about something worth exploring. Ideas are cheap. File
  them freely and prune them often.
- **Feature** (`type: feature`) is what an idea becomes once it is worth building. It states the
  outcome, the acceptance criteria and the approach. Promote an idea by editing its labels to
  `type: feature` and `stage: ready` and filling in those sections, or open a new feature that
  links the idea and close the idea.
- **Task** (`type: task`) is one PR's worth of work under a feature, with its own test steps. Add
  tasks to their feature as sub-issues (**Create sub-issue** on the feature), so the feature shows
  progress. Small features can skip tasks and be closed by a single PR.

`area:` labels say which part of the system an item touches: `kernels`, `agents`, `studio`,
`platform` or `devex`.

## Linking pull requests

Put `Closes #12` in the PR description, as the PR template prompts. The
[Board workflow](../.github/workflows/board.yml) then moves the issue:

- a draft PR moves it to **In progress**,
- a PR that is ready for review moves it to **Testing**,
- merging into `beta` closes it with a comment pointing at the PR.

GitHub only closes linked issues for merges into the default branch, which is `main`. The workflow
does this for `beta` instead, so `main` stays frozen.

## Views

Saved searches that work as columns:

- [Ideas](https://github.com/Mathuran/FormScript/issues?q=is%3Aissue+is%3Aopen+label%3A%22stage%3A+idea%22)
- [Ready to build](https://github.com/Mathuran/FormScript/issues?q=is%3Aissue+is%3Aopen+label%3A%22stage%3A+ready%22+-label%3Apaused+-label%3Ablocked)
- [In progress](https://github.com/Mathuran/FormScript/issues?q=is%3Aissue+is%3Aopen+label%3A%22stage%3A+in+progress%22)
- [Needs testing](https://github.com/Mathuran/FormScript/issues?q=is%3Aissue+is%3Aopen+label%3A%22stage%3A+testing%22)
- [Blocked or paused](https://github.com/Mathuran/FormScript/issues?q=is%3Aissue+is%3Aopen+label%3Ablocked%2Cpaused)

For a drag-and-drop board, create a GitHub Project (**Projects → New project → Board**), add the
repository's issues with the filter `repo:Mathuran/FormScript is:issue`, and group the board by
label, or add a single-select Status field with the same five stages.

## Labels

Labels are defined in [.github/labels.json](../.github/labels.json). After editing that file, run:

```bash
scripts/sync-labels.sh
```

It creates missing labels and updates colors and descriptions. It needs `gh` and `jq`.
