# Build a small piece of the bay

1. Check the [issue list](https://github.com/wolfebase/HavocBay/issues). Describe the change and the device you can test on. A brief is an idea, so check that nobody has already taken it.
2. Fork the repository into your own account. Clone **your fork** to an isolated workspace without credentials, production access or personal files. Create a branch with `git switch -c feature/my-change`.
3. Use Node.js 24. Read the package scripts and lockfiles. Follow [local setup](README.md#play-locally) on a trusted checkout. Check the current behavior before editing.
4. Run `npm run task` to list ideas. For a specific brief try `npm run task -- wheel`. You can also bring an approved issue. Read [AGENTS.md](AGENTS.md).
5. Run `npm run verify` and play the changed path. Check input, navigation away and back, cancellation and cleanup. For visual changes include a small before and after comparison with no personal data.
6. Inspect `git status --short` and `git diff`. Stage only the intended files, check `git diff --cached`, commit and push your branch to your fork. Open a pull request to `wolfebase/HavocBay` on `main`. A maintainer reviews changes before release.

## Bring your own assistant

The task command reads a local file and prints plain text. Use the same brief with an editor extension, a coding CLI, a hosted assistant you already subscribe to or an offline model. If your tool supports repository instructions, point it at AGENTS.md. For a chat model, provide only the public files relevant to the brief and ask for a patch.

Use your provider's own login and follow its usage terms. Keep keys and login cookies outside this project. Give an agent access only to your fork's workspace. Review commands before running them. Disable external tools and network access when unnecessary. Never grant an agent access to a live server, cloud dashboard, owner credentials or player data.

You are responsible for the patch, including licensing, testing and any model-generated code. Summarize what was assisted and what you verified. Skip private prompts, chat histories and account details.

## Review boundaries

Keep a pull request focused on one player-visible result. Discuss dependency changes, network protocol changes, authentication, CI or large assets before implementation. CI runs the client and server checks, disposable guest tests and production build. It has no deployment step. Review workflow and dependency changes before allowing an outside run. See [GitHub’s guidance on Actions](https://docs.github.com/en/actions/reference/security/secure-use).
