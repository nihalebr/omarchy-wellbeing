# Reference copies of bin/omarchy-wellbeing's per-row helpers as they were
# before the builtin rewrite. test/cli-reporter.test.ts checks the script's
# versions against these.
ref_fmt_dur() {
  local s=${1%.*}
  (( s < 0 )) && s=0
  if (( s >= 3600 )); then printf '%dh %02dm' $((s/3600)) $(((s%3600)/60))
  elif (( s >= 60 )); then printf '%dm' $((s/60))
  else printf '%ds' "$s"; fi
}
ref_pretty_name() {
  case "$1" in
    firefox|org.mozilla.firefox) echo Firefox ;;
    google-chrome|chrome) echo Chrome ;;
    chromium|chromium-browser) echo Chromium ;;
    brave-browser|brave) echo Brave ;;
    code|code-oss|code-url-handler) echo "VS Code" ;;
    Alacritty|org.alacritty.Alacritty) echo Alacritty ;;
    kitty) echo Kitty ;;
    ghostty|com.mitchellh.ghostty) echo Ghostty ;;
    org.omarchy.agent) echo "AI Agent" ;;
    org.gnome.Nautilus|nautilus) echo Files ;;
    spotify|com.spotify.Client) echo Spotify ;;
    org.telegram.desktop) echo Telegram ;;
    "") echo Desktop ;;
    *)
      if [[ $1 =~ ^(chrome|chromium|brave|brave-browser|msedge|microsoft-edge|vivaldi|vivaldi-stable|opera|helium)-(.+)$ ]]; then
        local rest="${BASH_REMATCH[2]}"
        rest="${rest%-Default}"
        rest="${rest%-Profile_*}"
        local host="${rest%%_*}"
        host="${host%.}"
        if [[ $host == *.*[a-z] ]]; then
          echo "$host"
          return
        fi
      fi
      local core="${1##*.}"
      core="${core//[-_]/ }"
      echo "$core" | awk '{for(i=1;i<=NF;i++)$i=toupper(substr($i,1,1))substr($i,2)}1'
      ;;
  esac
}
