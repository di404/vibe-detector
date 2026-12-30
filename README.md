# Vibe Detector

A userscript that shows how much of a GitHub profile is vibe coded.

![Vibe Detector on a GitHub profile](screenshot.png)

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) and allow it to run user scripts.
2. Open [vibe-detector.user.js](https://raw.githubusercontent.com/di404/vibe-detector/main/vibe-detector.user.js) and confirm the installation.
3. Visit any GitHub profile and click **Quick check** or **Full check** above the contribution graph.

## How it works

Each public commit falls into one of three groups:

- **Signed by AI:** the commit carries a signature or marker from a tool such as Claude, Copilot, Cursor or Codex.
- **AI files in repo:** the commit is unsigned, but the repository contains a file such as `CLAUDE.md` or `AGENTS.md`.
- **No sign of AI:** neither of the above.

The headline number adds the first two groups together. Days with those commits turn purple on the contribution graph, and days without commit data are faded.

The script also compares how many days a month the person was active before February 2025, when Claude Code launched, with the past year. A sharp rise is pointed out separately and does not change the headline number.

## Quick and full checks

A quick check samples a few hundred commits and usually takes a few seconds. A full check reads as many commits as it can and may take several minutes. Results are kept in your browser for seven days.

Adding a [GitHub token](https://github.com/settings/personal-access-tokens/new) makes checks faster and more thorough. It needs no permissions. It is stored by your userscript manager and is only sent to GitHub.

## Limits

The result is an estimate, not proof.

- It can be too high, because every unsigned commit in a repository with an AI config file is counted, even if it was written by hand or before the file was added.
- It can be too low, because many people turn signatures off and some tools never add them.
- Private repositories cannot be read.
- Activity can rise for many reasons, such as a new job or a new open source project.
