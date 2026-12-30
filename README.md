# Mission control

A local web page and a small command, `mc`, for one person who works with several Claude Code sessions at once. One session acts as the orchestrator: you give it work, it hands the work out, and the page shows what runs, what is stuck and what waits for you.

It is a small Node server without any packages to install. It runs on your own computer, listens on `127.0.0.1` only, and keeps everything in one folder.

**What it is not.** It is not a team tool: there is one user and one key. It does not run agents by itself; Claude Code does that, and nothing answers in the chat while the orchestrator session is closed. It is a personal tool made general, tested on Linux only so far (see [What was tested](#what-was-tested)). Read [SECURITY.md](SECURITY.md) before you use it, also for what it costs.

## A short tour

| Page | What you see |
|---|---|
| Work | What waits for you, tasks by status (drag them between columns), decisions to answer, Claude sessions |
| Chat | Messages with the orchestrator, with pictures (paste, drop or “+ Picture”, up to 4), and approval cards you sign with a passkey |
| Projects | Progress per project, and your backlog file |
| Pull requests, Issues | Your open pull requests and the issues in repositories you maintain, with reviews by the orchestrator |
| Repositories | Every repository in your project folder, with its worktrees and uncommitted changes |
| Performance | Processor, memory, disk and builds over time, and large build folders you can clear |
| Activity | Who changed what |

"Waiting for you" is at the top of every page. Your phone can get an alert when something new waits.

Build watching knows Rust's `cargo` only. Build folders are `target` and `node_modules`. Pull requests and issues come from github.com.

## What you need

- macOS or Linux
- Node.js 22.7 or newer
- `git`, `curl` and `bash`
- [GitHub's `gh`](https://cli.github.com), signed in (`gh auth login`). Without it, the pull request and issue pages stay empty.
- [Claude Code](https://claude.com/claude-code), recent enough for `claude agents --json`
- For your phone: [Tailscale](https://tailscale.com) or another private way in. For approvals: a device with Face ID, Touch ID or another passkey.

## Install

1. Get the files and make your settings:

   ```bash
   git clone https://github.com/stormer78/mission-control.git ~/mission-control
   cd ~/mission-control
   cp settings.example.json settings.json
   ```

2. Open `settings.json` and set `root` to the folder that holds your git repositories.
3. Put `mc` on your path. Midnight Commander and MinIO use the same name, so check with `command -v mc` first and choose another name if it is taken. The orchestrator's instructions say `mc`, so change them too in that case.

   ```bash
   mkdir -p ~/.local/bin && ln -s "$PWD/mc" ~/.local/bin/mc
   ```

4. Give Claude Code the orchestrator's instructions. Read them first, and change them to how you work:

   ```bash
   mkdir -p ~/.claude/agents && cp agents/orchestrator.md ~/.claude/agents/
   ```

## First start

```bash
mc start
mc open
```

`mc open` signs your browser in. On a computer without a screen, use `mc phone-link --print` through a pipe; the command tells you how.

Then start the orchestrator in your project folder, in a terminal that stays open:

```bash
cd ~/projects
claude --agent orchestrator
```

Say what you want to get done. It puts tasks on the board, and you can follow and answer on the page.

On Linux with systemd, `mc service install` makes it start with your user account. To keep it running while you are signed out, also run `loginctl enable-linger`. On macOS, run `mc start` after you sign in; there is no launch agent.

## On your phone

1. Install Tailscale on the computer and the phone, signed in to the same private network, with HTTPS certificates turned on.
2. Run `mc tailscale on`. It passes the private `https://…ts.net` address to the local port. It refuses if that address is used for something else already, or is open to the internet.
3. Run `mc phone-link` and open the copied link on the phone once. Treat it like a password.
4. On an iPhone, add the page to the Home Screen to get alerts. It then asks for the link once more.

With another private network, forward `localhost` over SSH: `ssh -L 4787:localhost:4787 your-computer`, then open the link from `mc phone-link --print`. Never put the page on the open internet.

**Approvals.** In Chat, choose "Set up" and use Face ID or Touch ID. The page shows a code. Type `mc passkey confirm CODE` in a terminal on the computer. From then on you can sign cards such as "Merge example/app#12 at commit …". A passkey belongs to one address, so set up `localhost` and the phone separately.

## Daily use

- Write to the orchestrator in its session, or on the page.
- Look at "Waiting for you": answer decisions, sign cards, do the things only you can do.
- "Ask to review" on a pull request gets you a verdict for one exact commit. You merge.
- `mc state` prints everything, `mc say` writes to the chat, `mc` alone lists all commands.

## Settings

All entries in `settings.json` are optional. Restart with `mc restart` after a change.

| Entry | Meaning |
|---|---|
| `name` | The name shown on the page, in the tab and on the phone |
| `port` | Local port, 4787 |
| `root` | The folder with your git repositories |
| `backlogFile` | List in that folder; open items are lines that start with `- [ ]` |
| `claudeConfigDir` | Claude Code's own folder |
| `releaseOwners` | GitHub accounts whose workflow runs are checked for waiting approvals; empty means every repository in `root` |
| `filmThemes` | Offers five more themes that play on films and brands |
| `pushContact` | Address that the push services of Apple, Google and others see as the sender. Use your own https or `mailto:` address if you like |
| `machine` | Name and limits: builds at once, free memory in %, free disk, memory per build |
| `buildWatchdog` | Off. When on, it **stops your newest cargo build** if memory or disk runs short |
| `remotes` | Other machines to watch over SSH, for example `{ "ssh": "desk-2", "name": "Desk", "root": "~/projects" }`. `ssh` is a name from `~/.ssh/config` that works without a password. The server only reads there |

`MC_SETTINGS`, `MC_DATA` and `MC_PORT` point to another settings file, data folder or port, for a second copy.

## Update, move, remove

- **Update:** `git pull && mc restart`. Your settings and data are not part of the repository. Compare `agents/orchestrator.md` with your own copy.
- **Back up:** copy the `data` folder. It holds secrets, so treat the copy the same way.
- **Remove:** `mc tailscale off` and `mc service remove` if you used them, then `mc stop`. Delete the folder, the link in `~/.local/bin` and `~/.claude/agents/orchestrator.md`. On your phone, remove the passkey and the Home Screen app.

## What was tested

`node --test` starts a real server in an empty folder, with stand-ins for `gh` and `claude`. It covers sign-in, the board, the chat and its pictures, approval cards with a passkey made in software, and clearing a folder.

Tested on Linux with Node 22. **Not tested:** macOS, a real browser, a real passkey, real alerts to a phone, real Tailscale (only a stand-in), other machines over SSH, and the systemd service (only that its file is valid).

## Third-party parts

- No packages, no bundled fonts, no picture or sound files. The page uses fonts that are on your device; the icons are drawn in the code.
- `test/push.test.mjs` holds the example values from section 5 of RFC 8291 (IETF).
- The optional themes copy the look of, and quote from, *The Matrix*, *Star Trek*, *Tron*, *2001: A Space Odyssey* and Barbie. Those names belong to their owners, who have nothing to do with this project. They are off unless you turn on `filmThemes`.
- Node.js, git, gh, curl, Tailscale and Claude Code are used but not included; each has its own licence or terms.

## Licence

[Apache License 2.0](LICENSE). You may use, change and share it, also at work. It comes without any warranty. It is a personal project, with no promise of support, and it is not made or endorsed by Anthropic, GitHub or Tailscale.
