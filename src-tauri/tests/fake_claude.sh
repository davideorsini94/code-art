#!/bin/sh
# Finto `claude` per i test del motore (src-tauri/src/claude/engine.rs). Non usa la rete né ~/.claude.
#
# Variabili d'ambiente:
#   FAKE_CLAUDE_OUT         cartella dove scrivere <sessione>.args, .cwd, .stdin (obbligatoria)
#   FAKE_CLAUDE_FIXTURE     file .jsonl da ristampare dopo ogni messaggio utente ricevuto su stdin
#   FAKE_CLAUDE_CRASH_AFTER se impostata: dopo N righe della fixture scrive su stderr ed esce con 1
#   FAKE_CLAUDE_BARRIER     se impostata a N: prima di ristampare aspetta (max 5 s) che N processi
#                           abbiano ricevuto un messaggio; scrive "ok" o "timeout" in <sessione>.barrier
#   FAKE_CLAUDE_STRAY       stderr|stdout: avvia un processo in background (sleep 5) che eredita quella pipe
#   FAKE_CLAUDE_EXIT_AT_START  al primo avvio della sessione esce subito con questo codice
#   FAKE_CLAUDE_HANG        dopo un messaggio utente resta bloccato (sleep 30 in background + wait), ignora stdin
#   FAKE_CLAUDE_NO_STDIN    non legge mai stdin: resta fermo (sleep 30 in background + wait)
#   FAKE_CLAUDE_REWIND_FAIL con --rewind-files: messaggio d'errore da stampare (uscita 1)
#
# Ogni avvio aggiunge una riga a <sessione>.spawns; prima di un'uscita volontaria scrive <sessione>.exited;
# FAKE_CLAUDE_HANG e FAKE_CLAUDE_NO_STDIN scrivono il pid del processo in background in <sessione>.hang.
#
# Una riga `control_request` della fixture sospende la ristampa finché su stdin non arriva una
# `control_response` (come la CLI vera, che aspetta la decisione dell'host); le `mcp_message` no.

out="$FAKE_CLAUDE_OUT"
sid=""
prev=""
for a in "$@"; do
  if [ "$prev" = "--session-id" ] || [ "$prev" = "--resume" ]; then sid="$a"; fi
  prev="$a"
done
[ -n "$sid" ] || sid="senza-sessione"

# `--rewind-files <messaggio>`: scrive gli argomenti in <sessione>.rewind ed esce (con FAKE_CLAUDE_REWIND_FAIL
# stampa l'errore come la CLI ed esce con 1)
case " $* " in
  *" --rewind-files "*)
    : > "$out/$sid.rewind"
    for a in "$@"; do printf '%s\n' "$a" >> "$out/$sid.rewind"; done
    if [ -n "$FAKE_CLAUDE_REWIND_FAIL" ]; then
      echo "Error: $FAKE_CLAUDE_REWIND_FAIL" >&2
      exit 1
    fi
    echo "Files rewound"
    exit 0
    ;;
esac

: > "$out/$sid.args"
for a in "$@"; do printf '%s\n' "$a" >> "$out/$sid.args"; done
echo x >> "$out/$sid.spawns"
case "$FAKE_CLAUDE_STRAY" in
  stderr) sleep 5 < /dev/null > /dev/null & ;;
  stdout) sleep 5 < /dev/null 2> /dev/null & ;;
esac
if [ -n "$FAKE_CLAUDE_EXIT_AT_START" ] && [ "$(grep -c . "$out/$sid.spawns")" -eq 1 ]; then
  : > "$out/$sid.exited"
  exit "$FAKE_CLAUDE_EXIT_AT_START"
fi
pwd -P > "$out/$sid.cwd"
: > "$out/$sid.stdin"
if [ -n "$FAKE_CLAUDE_NO_STDIN" ]; then
  sleep 30 < /dev/null &
  echo $! > "$out/$sid.hang"
  wait
  exit 0
fi

wait_barrier() {
  [ -n "$FAKE_CLAUDE_BARRIER" ] || return 0
  : > "$out/$sid.ready"
  i=0
  while [ "$i" -lt 100 ]; do
    n=$(ls "$out" | grep -c '\.ready$')
    if [ "$n" -ge "$FAKE_CLAUDE_BARRIER" ]; then echo ok > "$out/$sid.barrier"; return 0; fi
    sleep 0.05
    i=$((i + 1))
  done
  echo timeout > "$out/$sid.barrier"
}

replay() {
  [ -n "$FAKE_CLAUDE_FIXTURE" ] || return 0
  wait_barrier
  count=0
  while IFS= read -r line <&3; do
    printf '%s\n' "$line"
    count=$((count + 1))
    if [ -n "$FAKE_CLAUDE_CRASH_AFTER" ] && [ "$count" -ge "$FAKE_CLAUDE_CRASH_AFTER" ]; then
      echo "errore finto: connessione persa" >&2
      : > "$out/$sid.exited"
      exit 1
    fi
    case "$line" in
      # richieste al server MCP dell'host: la ristampa prosegue (le risposte arrivano dopo, lette dal ciclo
      # principale), così i test vedono se l'host risponde senza bloccare la lettura
      *'"subtype":"mcp_message"'*) ;;
      *'"type":"control_request"'*)
        while IFS= read -r ans; do
          printf '%s\n' "$ans" >> "$out/$sid.stdin"
          case "$ans" in *'"type":"control_response"'*) break ;; esac
        done
        ;;
    esac
  done 3< "$FAKE_CLAUDE_FIXTURE"
}

while IFS= read -r msg; do
  printf '%s\n' "$msg" >> "$out/$sid.stdin"
  case "$msg" in
    *'"type":"user"'*)
      if [ -n "$FAKE_CLAUDE_HANG" ]; then
        sleep 30 &
        echo $! > "$out/$sid.hang"
        wait
      fi
      replay
      ;;
  esac
done
exit 0
