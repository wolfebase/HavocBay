# Build a small piece of the bay

1. Check the [issue list](https://github.com/wolfebase/HavocBay/issues). Describe the change and the device you can test on. On the [board](https://wolfebase.github.io/HavocBay/), select a brief and check open issues. If a related issue exists, coordinate there. Otherwise choose **Request this task**, edit the proposed plan, then submit the issue. It stays open for maintainer confirmation.
2. Fork the repository into your own account. Clone **your fork** to an isolated workspace without credentials, production access or personal files. Create a branch with `git switch -c feature/my-change`.
3. Use Node.js 24. Read the package scripts and lockfiles. Follow [local setup](README.md#play-locally) on a trusted checkout. Check the current behavior before editing.
4. Run `npm run task` to list ideas. For a specific brief try `npm run task -- wheel`. You can also bring an approved issue. Read [AGENTS.md](AGENTS.md).
5. Run `npm run verify` and play the changed path. Check input, navigation away and back, cancellation and cleanup. For visual changes include a small before and after comparison with no personal data.
6. Inspect `git status --short` and `git diff`. Stage only the intended files, check `git diff --cached`, commit and push your branch to your fork. Open a pull request to `wolfebase/HavocBay` on `main`. A maintainer reviews changes before release.

## Bring your own assistant

The bridge requires Git and Node 24. It works before installing dependencies. Use a trusted fork of the public game. Check `package.json`, `tools/brief.mjs`, `tools/context.mjs` and `docs/tasks.json` before running an unfamiliar checkout. Never use an unreviewed pull request as your tooling.

1. Run `npm run task`. Choose a task ID such as `relay`.
2. Run `npm run --silent task -- relay --context`. The packet includes the brief, Git revision and the source files selected in `tools/context.mjs`. Source comes from committed Git blobs at HEAD. It excludes uncommitted edits. Committed private edits in those files would be included. Review the full packet before sharing.
3. Choose one path below. The project has no hosted AI account or key store. Your provider's normal subscription, usage limits and privacy settings apply.

### Editor or subscription chat

For an editor agent, open your fork and paste the short brief from the board. Point it to [AGENTS.md](AGENTS.md). This repo also includes Claude Code and GitHub Copilot instructions. For a chat window without repository access run `npm run --silent task -- relay --file`. Open the resulting Markdown file in `.local/`, inspect it and attach it to your own chat. Ask for a patch and a test plan.

### An authenticated command-line tool

The silent task command writes plain text to standard output. After inspecting the context you can pipe it to a tool you already use. These examples use a POSIX shell. Check your installed version's help, disable unneeded integrations and work in a disposable workspace without personal files or secrets.

```sh
npm run --silent task -- relay --context | codex exec --sandbox read-only -
npm run --silent task -- relay --context | claude --print --tools ""
```

Piping deliberately shares the packet with the selected assistant. The CLI runs under its own permissions. If you need a fully manual flow, use the file option.

### A model on your own machine

Use a trusted local listener supporting `POST /v1/chat/completions` without authentication. For example, see [Ollama's compatibility reference](https://docs.ollama.com/api/openai-compatibility). Substitute the exact name of a model you have already installed for MODEL. Check that your server is configured to keep inference local.

```sh
npm run --silent task -- relay --context
npm run --silent task -- relay --local MODEL
npm run --silent task -- relay --local MODEL --port 1234
```

Choose one of the last two commands. The default port is 11434. The bridge sends one request to 127.0.0.1. It supplies no credentials and follows no redirects. Only the model's message text is printed. A downstream model server may have its own logs or remote forwarding. Use it only if you trust its configuration. Treat replies as suggestions. Never pipe a response to a shell or directly apply an unreviewed patch.

### Keep control of the change

Use your provider's own login and follow its usage terms. Keep keys and login cookies outside this project. Give an agent access only to your fork's workspace. Review commands before running them. Disable external tools and network access when unnecessary. Never grant an agent access to a live server, cloud dashboard, owner credentials or player data.

You are responsible for the patch, including licensing, testing and any model-generated code. Summarize what was assisted and what you verified. Skip private prompts, chat histories and account details.

## Review boundaries

Keep a pull request focused on one player-visible result. Discuss dependency changes, network protocol changes, authentication, CI or large assets before implementation.

CI uses the base branch’s validator to check file paths, file modes and common credential patterns. The first pull request adding the validator needs a manual check. CI also checks client and server types, tests guest and account saves, chat moderation, update prompts and contributor tools, then builds the game. It has no deployment step. Review workflow and dependency changes before allowing an outside run. See [GitHub’s guidance on Actions](https://docs.github.com/en/actions/reference/security/secure-use).
