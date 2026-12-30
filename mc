#!/bin/bash
# mc start|stop|restart|status|open|state|capacity|measure | mc say TEXT | mc read ID | mc ask TEXT | mc use-approval ID | mc withdraw ID | mc clear ID [--check] | mc inbox
# mc save KIND JSON | mc remove KIND ID | mc review PR_URL ok|changes HEAD_COMMIT SUMMARY | mc restore SESSION_ID | mc passkey confirm|remove CODE
# mc tailscale on|off | mc phone-link [--print] (the sign-in link for your other devices) | mc new-link (signs every browser out) | mc service print|install|remove (Linux)
# KIND: projects tasks decisions actions reviews requests keepouts aside ignores. JSON with a known "id" updates that item.
# tasks also take "folders": more places the task builds in, as folders below the project folder, separated by spaces (NAME* for any ending), so its builds show its title.
# actions also take "command" (shown with a Copy button and kept exactly, up to 4000 characters) and "holds" (one short sentence: what waits behind it).
set -euo pipefail
SELF="${BASH_SOURCE[0]}"; while [ -L "$SELF" ]; do T="$(readlink "$SELF")"; case "$T" in /*) SELF="$T";; *) SELF="$(dirname "$SELF")/$T";; esac; done # it may be called through a link in ~/bin
D="$(cd "$(dirname "$SELF")" && pwd -P)"; NODE="${MC_NODE:-node}"
command -v "$NODE" >/dev/null || { echo "Node.js 22 or newer is needed, and was not found" >&2; exit 1; }
SET="$("$NODE" "$D/settings.mjs")" || exit 1
{ read -r P; read -r DATA; read -r CLAUDE; read -r _; } <<<"$SET"
U="http://127.0.0.1:$P"; UNIT="mission-control-$P.service"; LINUX=; [ "$(uname)" != Linux ] || LINUX=1
[ ! "$LINUX" ] || export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
UNITFILE="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$UNIT"
# JSON from name/value pairs, and one value out of JSON.
json() { "$NODE" -e 'const o={},a=process.argv.slice(1); for(let i=0;i<a.length;i+=2) o[a[i]]=a[i+1]; console.log(JSON.stringify(o))' -- "$@"; }
# True when systemd runs this very copy.
service() { [ "$LINUX" ] && command -v systemctl >/dev/null && [ "$(systemctl --user show -P WorkingDirectory "$UNIT" 2>/dev/null)" = "$D" ]; }
# The token goes to curl by stdin config, so it never shows in the process list.
call() { printf 'header = "Authorization: Bearer %s"\n' "$(cat "$DATA/token")" | curl -sS --noproxy '*' --compressed --fail-with-body --max-time 10 -K - "$@"; }
send() { call -H 'Content-Type: application/json' --data-binary "$2" "$U/api/$1"; }
up() { [ -f "$DATA/token" ] && call -o /dev/null "$U/api/state" 2>/dev/null; }
pid() { local p; p="$(cat "$DATA/pid" 2>/dev/null)" && [[ "$(ps -p "$p" -o command= 2>/dev/null)" == *"$D/server.mjs"* ]] && echo "$p"; }
wait_up() { for _ in $(seq 40); do up && { echo "Running at http://localhost:$P"; exit; }; sleep .25; done; echo "Did not start; see $DATA/server.log" >&2; tail -n 3 "$DATA/server.log" >&2; exit 1; }
copy() { if command -v pbcopy >/dev/null; then pbcopy; elif [ "${WAYLAND_DISPLAY:-}" ] && command -v wl-copy >/dev/null; then wl-copy; elif [ "${DISPLAY:-}" ] && command -v xclip >/dev/null; then xclip -selection clipboard; else cat >/dev/null; return 1; fi; }
ts() { local t; t="$(command -v tailscale || echo /Applications/Tailscale.app/Contents/MacOS/Tailscale)"; "$t" "$@"; }
# What `tailscale serve` does now at the HTTPS port: "free", "ours", or "other". Another program's address is never replaced.
serving() { ts serve status --json | "$NODE" -e '
  const s=JSON.parse(require("fs").readFileSync(0,"utf8")||"{}")??{}, web=Object.entries(s.Web??{}).filter(([k])=>k.endsWith(":443"));
  if(Object.entries(s.AllowFunnel??{}).some(([k,v])=>v&&k.endsWith(":443"))) console.log("public");
  else if(!web.length) console.log(s.TCP?.["443"]?"other":"free");
  else console.log(web.every(([,w])=>Object.entries(w.Handlers??{}).every(([p,h])=>p==="/"&&new RegExp("^http://(127\\.0\\.0\\.1|localhost):"+process.argv[1]+"/?$").test(h.Proxy??"")))?"ours":"other")' "$P"; }
unit() {
  local n; n="$("$NODE" -p process.execPath)"
  case "$D$n" in *[!A-Za-z0-9/._+-]*) echo "The service needs a folder without spaces or special characters" >&2; exit 1;; esac
  [ -z "${MC_DATA:-}${MC_SETTINGS:-}${MC_PORT:-}" ] || { echo "The service reads settings.json only; unset MC_DATA, MC_SETTINGS and MC_PORT" >&2; exit 1; }
  cat <<EOF
# Mission control as a service of your own user. It listens on 127.0.0.1 only. Made by: mc service install
[Unit]
Description=Mission control on port $P
StartLimitIntervalSec=300
StartLimitBurst=5
[Service]
WorkingDirectory=$D
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=$n $D/server.mjs
UMask=0077
StandardOutput=append:$DATA/server.log
StandardError=append:$DATA/server.log
Restart=on-failure
RestartSec=5
NoNewPrivileges=yes
LockPersonality=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK
[Install]
WantedBy=default.target
EOF
}
case "${1:-help}" in
  start) if pid >/dev/null || up; then echo "Already running at http://localhost:$P"; exit; fi
    umask 077; mkdir -p "$DATA"
    if service; then systemctl --user start "$UNIT"; wait_up; fi
    nohup "$NODE" "$D/server.mjs" >>"$DATA/server.log" 2>&1 </dev/null & echo $! >"$DATA/pid"; wait_up;;
  stop) if service; then systemctl --user stop "$UNIT"; echo Stopped; elif p="$(pid)"; then kill "$p"; for _ in $(seq 20); do pid >/dev/null || break; sleep .1; done; rm -f "$DATA/pid"; echo Stopped; else echo "Not running"; fi;;
  restart) "$D/mc" stop; "$D/mc" start;;
  status) if up; then echo "Running at http://localhost:$P"; else echo "Not running"; exit 1; fi;;
  open) up || "$D/mc" start; L="http://localhost:$P/?key=$(cat "$DATA/site-key")"
    if [ ! "$LINUX" ]; then open "$L"; elif [ "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v xdg-open >/dev/null; then xdg-open "$L" >/dev/null 2>&1; else echo "No browser here. Use: mc phone-link --print"; fi;;
  review) send save/reviews "$(json pr "${2:?PR link}" status "${3:?ok or changes}" head "${4:?full commit id}" summary "${5:?summary}")"; echo;;
  state) call "$U/api/state";;
  capacity) # how many more heavy builds this machine can take now, by the limits in settings.json
    call "$U/api/state" | "$NODE" -e '
      const s=JSON.parse(require("fs").readFileSync(0,"utf8")),l=s.machines[0].limits,d=s.live.machine.data; if(!d){console.error("Nothing measured yet; try again in a few seconds");process.exit(1)}
      const free=d.mem.freePct,disk=d.disk.free/1e9,run=d.builds.length,more=disk<l.diskGB?0:Math.max(0,Math.min(l.builds-run,Math.floor((free-l.memPct)*d.mem.total/2**30/100/l.gbPerBuild)));
      console.log(`${more} more (running: ${run}; memory free: ${free}%; disk free: ${Math.round(disk)} GB)`)';;
  say) # mc say TEXT: a chat message to the user; "-" reads it from standard input
    if [ "${2:-}" = - ]; then T="$(cat)"; else T="${2:?text}"; fi
    send save/messages "$(json text "$T")" >/dev/null && echo Sent;;
  ask) # mc ask TEXT: ask the user to approve one exact action on the site; prints the approval's id
    send ask/new "$(json text "${2:?text}")" | "$NODE" -e 'const a=JSON.parse(require("fs").readFileSync(0,"utf8")); if(!a.id){console.error(a.error);process.exit(1)} console.log(a.id)';;
  use-approval) send ask/use "$(json id "${2:?id}")"; echo;; # checks the signature and spends the approval; prints what was approved
  withdraw) send ask/withdraw "$(json id "${2:?id}")"; echo;;
  clear) "$NODE" "$D/clear-folder.mjs" "${@:2}";; # mc clear ID [--check]: delete the build folder of one signed "Clear now" approval
  inbox) echo "$DATA/inbox.jsonl";; # one line for each thing done on the site; the orchestrator watches it
  measure) send refresh '{"builds":true}' >/dev/null; echo "Measuring build folders again";;
  passkey) # only with a code the user read from their own screen
    case "${2:-}" in confirm|remove) ;; *) echo "Usage: mc passkey confirm|remove CODE" >&2; exit 2;; esac
    send "passkey/$2" "$(json code "${3:?code}")"; echo;;
  read) send save/messages "$(json id "${2:?id}")"; echo;; # tell the user their messages up to this one were read
  save) send "save/${2:?kind}" "${3:?JSON}"; echo;;
  remove) send "remove/${2:?kind}" "$(json id "${3:?id}")"; echo;;
  restore) # put a kept transcript back where `claude --resume ID` looks for it
    [[ "${2:-}" =~ ^[0-9a-f-]{36}$ ]] || { echo "Usage: mc restore SESSION_ID" >&2; exit 2; }
    f=; for x in "$DATA"/sessions/*/"$2.jsonl"; do [ -f "$x" ] && { f="$x"; break; }; done; [ -n "$f" ] || { echo "No saved copy" >&2; exit 1; }
    t="$CLAUDE/projects/$(basename "$(dirname "$f")")"; mkdir -p "$t"
    if [ -e "$t/$2.jsonl" ]; then echo "Still there; nothing to do"; else cp -p "$f" "$t/"; echo "Restored"; fi;;
  tailscale)
    case "${2:-}" in
      on) case "$(serving)" in
            free|ours) ;;
            public) echo "This computer's Tailscale address is open to the internet (Funnel). Turn that off first: Mission control must stay private." >&2; exit 1;;
            other) echo "Tailscale already serves something else at this computer's HTTPS address; nothing was changed. See: tailscale serve status" >&2; exit 1;;
            *) echo "Could not read what Tailscale serves now; nothing was changed" >&2; exit 1;; esac
        n="$(ts status --json | "$NODE" -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).Self.DNSName.replace(/\.$/,"")')"
        (umask 077; mkdir -p "$DATA"; echo "$n" >"$DATA/tailnet-host"); "$D/mc" restart; ts serve --bg "$P" </dev/null; echo "https://$n";;
      off) if [ "$(serving)" = ours ]; then ts serve --https=443 off; fi; rm -f "$DATA/tailnet-host"; "$D/mc" restart;;
      *) echo "Usage: mc tailscale on|off" >&2; exit 2;;
    esac;;
  phone-link) # the link is a password: never on a screen or in a log by accident
    [ -f "$DATA/site-key" ] || { echo "Run: mc start" >&2; exit 1; }
    B="http://localhost:$P"; [ ! -f "$DATA/tailnet-host" ] || B="https://$(cat "$DATA/tailnet-host")" # without Tailscale: for a browser at the other end of an ssh tunnel
    L="$B/?key=$(cat "$DATA/site-key")"
    if [ "${2:-}" = --print ]; then
      [ ! -t 1 ] || { echo "It is not shown on a screen. Send it through a pipe, for example: ssh THIS-COMPUTER $D/mc phone-link --print | pbcopy" >&2; exit 2; }
      printf %s "$L"
    elif printf %s "$L" | copy; then echo "Sign-in link copied. Treat it like a password."; [ -f "$DATA/tailnet-host" ] || echo "It works on this computer only. For a phone, run: mc tailscale on"
    else echo "No clipboard here. From the other computer: ssh THIS-COMPUTER $D/mc phone-link --print | pbcopy" >&2; exit 1; fi;;
  new-link) rm -f "$DATA/site-key"; "$D/mc" restart; echo "Every browser is signed out. Sign in again with: mc open, mc phone-link";;
  service)
    [ "$LINUX" ] || { echo "Only for Linux with systemd. On macOS run mc start after you sign in." >&2; exit 1; }
    case "${2:-}" in
      print) unit;;
      install) unit >/dev/null; if [ -e "$UNITFILE" ] && ! grep -qxF "WorkingDirectory=$D" "$UNITFILE"; then echo "$UNITFILE belongs to another copy; nothing was changed" >&2; exit 1; fi
        "$D/mc" stop >/dev/null; umask 077; mkdir -p "$DATA" "$(dirname "$UNITFILE")"; unit >"$UNITFILE"; systemctl --user daemon-reload; systemctl --user enable --now "$UNIT"; wait_up;;
      remove) if [ -e "$UNITFILE" ] && grep -qxF "WorkingDirectory=$D" "$UNITFILE"; then systemctl --user disable --now "$UNIT"; rm -f "$UNITFILE"; systemctl --user daemon-reload; echo Removed; else echo "No service of this copy"; fi;;
      *) echo "Usage: mc service print|install|remove" >&2; exit 2;;
    esac;;
  *) sed -n 2,7p "$D/mc"; exit 2;;
esac
