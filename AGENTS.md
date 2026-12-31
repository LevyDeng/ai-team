# Project instructions

- Simplified Chinese is the default language for every user-facing interface in AI 小队 (ai-team), including navigation, menus, buttons, labels, accessibility text, confirmations, empty states, and application-generated errors. Check each affected page and interaction for English-only UI before finishing a change.
- Preserve product names, model identifiers, commands, file paths, provider output, and user-authored content in their original form. When surfacing a raw diagnostic, present the actionable explanation in Simplified Chinese.
- Keep source comments, internal identifiers, developer logs, and test fixtures in English unless explicitly requested otherwise.
- Keep promotional video production files local. Put new temporary media work under the repository-root `.tmp/` directory.
- After completing and verifying an implementation or fix, commit the changes for that task locally before reporting completion. Treat the task request as authorization for this local commit unless the user asks to leave the changes uncommitted.

## Commit Convention (Vue Style)

Follow the Vue-style Conventional Commits format for all commit messages. Mixed Simplified Chinese and English is allowed.

```text
type(module): desc

body/list

footer
```

- **`type`**: Use one of `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
- **`module`** (optional when the change is repo-wide): Short module or area name such as `ui`, `chat`, `git`, `acp`, `codex`, `mobile`, `workflow`, `workbench`, `docs`, `readme`.
- **`desc`**: Concise summary of the change (mixed Chinese/English allowed, e.g., `feat(chat): 支持工具调用内联输出展示` or `fix(ui): 修复执行过程内 Markdown 列表错乱`).
- **`body/list`** (optional for trivial edits; recommended for multi-part changes): Concise explanation or bullet list of key changes and rationale.
- **`footer`** (optional): Breaking changes (`BREAKING CHANGE: ...`) or issue/PR references (`Refs #2`, `Closes #...`).
