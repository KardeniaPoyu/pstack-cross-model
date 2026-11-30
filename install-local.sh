#!/usr/bin/env bash
set -euo pipefail
if [[ $# -gt 1 || (${1:-} != "" && ${1:-} != "--daily") ]]; then
  echo "Usage: bash install-local.sh [--daily]" >&2
  exit 2
fi
daily=${1:-}
root=$(cd -- "$(dirname -- "$0")" && pwd -P)
command -v git >/dev/null
node -e 'if (Number(process.versions.node.split(".")[0]) < 20) throw Error("Node 20+ required")'
bin="$HOME/.local/bin"
playbooks="$HOME/.agents/playbooks"
config="${XDG_CONFIG_HOME:-$HOME/.config}"
units="$config/systemd/user"
sources=("$root/bin/verify.mjs" "$root/bin/eval.mjs" "$root/bin/advise.mjs" "$root/bin/record.mjs" "$root/bin/board.mjs")
targets=("$bin/pstack-verify" "$bin/pstack-eval" "$bin/pstack-advise" "$bin/pstack-record" "$bin/pstack-board")
for name in cross-model-planning cross-model-shipping; do
  sources+=("$root/.agents/playbooks/$name.md")
  targets+=("$playbooks/$name.md")
done
if [[ -n "$daily" ]]; then
  command -v systemctl >/dev/null
  systemctl --user show-environment >/dev/null
  for unit in pstack-cross-model-eval.service pstack-cross-model-eval.timer; do
    sources+=("$root/systemd/$unit")
    targets+=("$units/$unit")
  done
fi

for i in "${!targets[@]}"; do
  dest=${targets[i]}
  if [[ (-e "$dest" || -L "$dest") && ! "${sources[i]}" -ef "$dest" ]]; then
    echo "Existing file points elsewhere: $dest" >&2
    exit 1
  fi
done
for i in "${!targets[@]}"; do
  dest=${targets[i]}
  mkdir -p -- "$(dirname -- "$dest")"
  if [[ ! -e "$dest" ]]; then ln -s -- "${sources[i]}" "$dest"; fi
done
"$bin/pstack-verify" --help >/dev/null
"$bin/pstack-eval" --help >/dev/null
"$bin/pstack-advise" --help >/dev/null
"$bin/pstack-record" --help >/dev/null
"$bin/pstack-board" --help >/dev/null

checker=${PSTACK_CHECK_PLAYBOOKS:-}
if [[ -z "$checker" ]]; then
  shopt -s nullglob
  candidates=("$HOME"/.codex/plugins/cache/pstack-claude/pstack/*/skills/poteto-mode/scripts/check-playbooks.mjs)
  if (( ${#candidates[@]} )); then checker=$(printf '%s\n' "${candidates[@]}" | sort -V | tail -n 1); fi
fi
if [[ -n "$checker" ]]; then node "$checker" "$HOME"; else
  echo "Installed playbook; pstack checker unavailable. Set PSTACK_CHECK_PLAYBOOKS to validate the installed plugin."
fi
echo "Installed pstack-verify, pstack-eval, pstack-advise, pstack-record and pstack-board in $bin from $root"
if [[ -n "$daily" ]]; then
  mkdir -p -- "$config/pstack-cross-model"
  envfile=$(mktemp "$config/pstack-cross-model/paths.env.XXXXXX")
  trap 'rm -f -- "$envfile"' EXIT
  node -e 'const p=process.env.PATH; if (/[\r\n]/.test(p)) throw Error("PATH contains a newline"); console.log("PATH="+JSON.stringify(p))' > "$envfile"
  mv -- "$envfile" "$config/pstack-cross-model/paths.env"
  systemctl --user daemon-reload
  systemctl --user enable --now pstack-cross-model-eval.timer
  systemctl --user start --no-block pstack-cross-model-eval.service
  systemctl --user list-timers pstack-cross-model-eval.timer
fi
