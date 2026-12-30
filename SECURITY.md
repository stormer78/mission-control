# Security

Mission control shows your work and lets one Claude Code session ask you for approvals. Read this before you install it.

## Who can reach it

- The server listens on `127.0.0.1` only. That can't be changed in the settings, on purpose. It has no protection for the open internet: don't put it behind a public address, a public tunnel or Tailscale Funnel.
- Other devices come in through Tailscale (`mc tailscale on`) or an SSH tunnel. Everyone in your Tailscale network can then see the sign-in page and the app icon, but nothing else without the key.
- It answers only to its own host names and accepts changes only from its own page or from `mc`. That keeps other websites in your browser out.

## Two keys

| File in `data/` | Used by | Can do |
|---|---|---|
| `site-key` | Browsers, through the sign-in link and a cookie | Read everything on the page, add and change items, sign cards with a passkey |
| `token` | `mc` | The same without signing, plus: write as the orchestrator, ask for approvals, spend them, confirm a passkey |

- The sign-in link is a password. Anyone who has it can read your board. The cookie lasts a year.
- Lost a phone? `mc new-link` signs out every browser. Pictures from the chat can stay in that browser's cache for a day. Then remove that phone's passkey with `mc passkey remove CODE`, and its alerts on the page.
- Browsers send cookies for `localhost` to every port. A program you open at another `localhost` port in the same browser can see the site key. Don't open local servers there that you don't trust.
- `mc open` hands the link to your browser, so it is visible in the process list for a moment and may stay in the browser history. Don't run this on a computer that you share with people you don't trust.

## Approval cards, and what they can't do

A card names one action. Your passkey signs that exact text together with a random value. `mc use-approval` checks the signature again and spends it: one use, at most 12 hours.

**A click is not an approval.** Any program that runs under your user account can read both keys. It can write to the board, answer a decision, send a chat message as you, or edit the files. So the orchestrator is told to act on a card only if `mc use-approval` succeeds, and to treat everything else on the page as a wish.

The limits:
- The check protects against mistakes and simple misuse, not against a hostile program under your own account. Such a program could confirm its own passkey or change the server.
- The orchestrator follows its instructions because it is told to. Nothing in this program forces it. Claude Code's own permission checks are the real barrier, so keep them on.
- The signature proves you approved the text, not that the text is a good idea. Read the card.
- "Clear now" is the one approval that leads to a deletion by this program (`mc clear`). It deletes only a `target` or `node_modules` folder below your project folder, after it checked that nothing uses it.

## What is stored, and where

Everything is in `data/` inside the program's folder, readable only by you. Nothing is encrypted.

- `board.json`, `inbox.jsonl`: board, chat, approvals, and everything done on the page
- `chat-images/`: pictures you send in the chat. Your browser draws each one again first, which drops hidden data such as the place it was taken; the server itself does not remove any. A picture goes when its message goes (after 300 newer ones). When 200 are stored, the oldest go first. Look at what a screenshot shows before you send it: the orchestrator reads it, so it goes to Anthropic too
- `token`, `site-key`, `passkeys.json` (public keys), `push-key.json`, `push.json` (device addresses)
- `sessions/`: **copies of the Claude transcripts linked to your tasks**, kept after Claude Code deletes its own. They hold whatever you and the agents read, which may include secrets
- `history/` (load, 90 days), `builds.json`, `pr-seen.json`, `server.log`

`.gitignore` keeps `data/` and `settings.json` out of git. Don't sync or share the folder.

## What leaves your computer

- Requests to GitHub through your own `gh`.
- SSH to machines you list in `remotes`, with a fixed script that only reads.
- Alerts, if you turn them on: one of three fixed sentences, encrypted, through the push service of your browser's maker. No titles or other content.

What Claude Code sends to Anthropic is a matter between you and Claude Code. The orchestrator reads the board, so what is on the board goes there too.

## What it does on your computer

The server runs `git`, `gh`, `claude agents`, `ps` and similar programs to read. It writes only in `data/`. If you turn on `buildWatchdog`, it also ends cargo builds that run under your account.

## Permissions for the session

The orchestrator needs to run `mc`, and to read and start work in your project folder. Start with Claude Code's normal permission mode and allow more only when you see what it asks for. Always let it ask before it confirms a passkey, for example in `~/.claude/settings.json`:

```json
{ "permissions": { "ask": ["Bash(mc passkey:*)", "Bash(git push:*)", "Bash(gh pr merge:*)", "Bash(gh release:*)"] } }
```

Such rules match the text of a command, so they catch the normal case and not every way around it. Text from pull requests, issues and web pages can try to steer an agent. The instructions tell it not to follow them, which helps but is no guarantee.

## Cost

An orchestrator with several sub-agents uses many more tokens than one session, because each agent reads its own context, and a session that watches the page all day keeps using some. Start with one or two agents, watch your usage, and close the session when you don't need it. The server itself uses no tokens.

## Report a problem

Please don't open a public issue for a security problem. Use "Report a vulnerability" under Security in this repository, if its owner has turned that on.
