#!/bin/sh
# Installs, updates or removes the RFE agent and/or the desktop app on any Linux distro, for the user who runs it. Run it
# without sudo: only opening the firewall (it asks first) and --setcap use sudo, for the system's own tools.
#
#   curl -fsSL https://raw.githubusercontent.com/ZaidQamhieh/rfe/master/tools/install.sh | sh -s -- [options]
#
#   agent | desktop | all   what to install (default: all; the desktop app is for x86-64 only)
#   --version X.Y.Z         that release, also to go back to an older one (default: the newest)
#   --share-root DIR        first install: the folder phones may see (default: ~/RFE Files)
#   --bin-dir DIR           where the programs go (default: ~/.local/bin)
#   --no-service            do not start the agent at login
#   --setcap                let the agent also listen on port 443 (sudo setcap); an update keeps it
#   --uninstall             remove what this script installed; settings and paired phones stay
#   --skip-signature        only for a release older than the signed checksums: trust the checksums alone
#
# Every download is checked against the release's SHA256SUMS, and SHA256SUMS against its ed25519 signature under the key
# below, before anything is installed. That needs OpenSSL 3.
#
# The agent is rfe, rfe-indexd (search) and rfe-sidecars.txt, installed together: it refuses a helper that does not match
# that file. The desktop app is an AppImage with an entry in the app menu.
set -eu

# The release signing public key (ed25519, as a PEM body): the one desktop/src-tauri/src/updates.rs and
# tools/update-keys.env hold. The private half is a secret of the release workflow.
RELEASE_KEY_PEM=MCowBQYDK2VwAyEADHtprA4LCMpsbPDBLFKIcOmVBq7uz1n84QdgFKSBusI=

REPO=${RFE_REPO:-ZaidQamhieh/rfe}

die() { echo "install.sh: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is required"; }
download() { curl -fsSL --proto '=https' --retry 3 --connect-timeout 20 -o "$@"; }

# Everything runs from main, called on the last line: a script that arrives cut off then does nothing.
main() {
  what="" agent_version="" desktop_version="" bin_dir=${XDG_BIN_HOME:-$HOME/.local/bin}
  service=1 setcap=0 uninstall=0 share_root="" verify_sig=1
  while [ $# -gt 0 ]; do
    case $1 in
      agent|desktop|all) what=$1 ;;
      --version) agent_version=${2:?}; desktop_version=$2; shift ;;
      --agent-version) agent_version=${2:?}; shift ;;
      --desktop-version) desktop_version=${2:?}; shift ;;
      --bin-dir) bin_dir=${2:?}; shift ;;
      --share-root) share_root=${2:?}; shift ;;
      --no-service) service=0 ;;
      --setcap) setcap=1 ;;
      --uninstall) uninstall=1 ;;
      --skip-signature) verify_sig=0 ;;
      -h|--help) usage; exit 0 ;;
      *) die "unknown option: $1 (--help lists them)" ;;
    esac
    shift
  done

  [ "$(uname -s)" = Linux ] || die "this script is for Linux; Windows and macOS: https://github.com/$REPO/blob/master/docs/host-setup.md"
  [ "$(id -u)" != 0 ] || die "run it as yourself, without sudo: the agent shares the files of the user it runs as"
  case $(uname -m) in
    x86_64|amd64) arch=amd64 ;;
    aarch64|arm64) arch=arm64 ;;
    *) die "there is no RFE for this CPU: $(uname -m)" ;;
  esac
  # The desktop app needs x86-64, so elsewhere "everything" is the agent.
  if [ -z "$what" ]; then if [ "$arch" = amd64 ]; then what=all; else what=agent; fi; fi
  [ "$what" = agent ] || [ "$arch" = amd64 ] || die "the desktop app is only built for x86-64; use: agent"
  case $bin_dir in /*) ;; *) bin_dir=$PWD/$bin_dir ;; esac

  data_dir=${XDG_DATA_HOME:-$HOME/.local/share}
  apps_dir=$data_dir/applications
  icon_dir=$data_dir/icons/hicolor/128x128/apps
  appimage=$bin_dir/rfe-desktop.AppImage
  desktop_file=$apps_dir/app.rfe.desktop.desktop
  unit=$HOME/.config/systemd/user/rfe.service # where `rfe install` writes it
  supervised=$HOME/.rfe-app # where `rfe install -launcher` puts the launcher and its versions
  agent_data=${RFE_DATA_DIR:-$HOME/.rfe}

  if [ "$uninstall" = 1 ]; then uninstall; exit 0; fi

  need curl
  need tar
  need sha256sum
  if [ "$verify_sig" = 1 ]; then
    need awk
    command -v openssl >/dev/null 2>&1 && openssl version | grep -q '^OpenSSL [3-9]' ||
      die "checking the release signature needs OpenSSL 3 or newer; install it and run this again"
  else
    echo "install.sh: --skip-signature: checking downloads against SHA256SUMS only" >&2
  fi
  if [ "$what" != desktop ]; then check_agent_install; fi
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp" "$bin_dir"/.rfe*.new' EXIT
  mkdir -p "$bin_dir"

  first_run=0
  if [ "$what" != desktop ]; then install_agent; fi
  if [ "$what" != agent ]; then install_desktop; fi
  case ":$PATH:" in *":$bin_dir:"*) ;; *) echo "note: $bin_dir is not on your PATH; log out and in, or add it" ;; esac
  if [ "$first_run" = 1 ]; then pair_phone; fi
}

usage() {
  cat <<'EOF'
usage: install.sh [agent|desktop|all] [--version X.Y.Z] [--share-root DIR] [--bin-dir DIR]
                  [--no-service] [--setcap] [--uninstall] [--skip-signature]
Installs or updates RFE for you, without root. Run it again to update; --version X.Y.Z also goes back to an older
release. --uninstall keeps your settings and paired phones.
EOF
}

refresh_menu() {
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$apps_dir" 2>/dev/null || true
  command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -t "$data_dir/icons/hicolor" 2>/dev/null || true
}

user_systemd() { command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; }

# The login service starts another program than the one in $bin_dir (another folder, a package, the launcher).
other_unit() {
  [ -f "$unit" ] || return 1
  for program in "$bin_dir/rfe" "$(readlink -f "$bin_dir/rfe")"; do
    ! grep -qxF -e "ExecStart=\"$program\"" -e "ExecStart=$program" "$unit" || return 1
  done
}

launcher_unit() { grep -qF "$supervised/rfe-launcher" "$unit"; }

uninstall() {
  if [ "$what" != desktop ]; then
    if [ -f "$unit" ] && other_unit && ! launcher_unit; then
      echo "the login service in $unit starts another program than $bin_dir/rfe, so it stays"
    elif [ -f "$unit" ]; then
      if [ -x "$bin_dir/rfe" ]; then
        "$bin_dir/rfe" uninstall || die "the agent could not be stopped, so nothing was removed; stop it and run this again"
      else
        systemctl --user disable --now rfe.service 2>/dev/null || true
        rm -f "$unit"
      fi
    fi
    rm -f "$bin_dir/rfe" "$bin_dir/rfe.bak" "$bin_dir/rfe-indexd" "$bin_dir/rfe-thumbd" "$bin_dir/rfe-sidecars.txt"
    [ -f "$unit" ] || [ ! -f "$supervised/state.json" ] || rm -rf "$supervised"
    echo "agent removed; your shared files, settings and paired phones are still there"
    echo "to forget the phones and settings too: rm -r $agent_data"
  fi
  if [ "$what" != agent ]; then
    rm -f "$appimage" "$desktop_file" "$icon_dir/app.rfe.desktop.png"
    refresh_menu
    echo "desktop app removed"
    [ ! -d "$data_dir/app.rfe.desktop" ] || echo "to forget its computers and settings too: rm -r $data_dir/app.rfe.desktop"
  fi
}

# Refuses before the download what would leave two agents, or a service that runs another one than was installed.
check_agent_install() {
  [ ! -e /usr/bin/rfe ] || [ "$bin_dir" = /usr/bin ] ||
    die "the rfe package is installed on this computer: update it with your package manager, or remove it first"
  if other_unit; then
    if launcher_unit; then
      die "this agent runs under rfe-launcher and has its own updates: rfe update stage -root ~/.rfe-app, then rfe update apply -root ~/.rfe-app -version X.Y.Z, then systemctl --user restart rfe"
    fi
    die "the login service in $unit starts another program than $bin_dir/rfe: pass its folder with --bin-dir, or remove that agent first"
  fi
  if [ "$setcap" = 1 ]; then need setcap; fi
}

# hex2bin writes the bytes of the hex text on stdin (lower case, no spaces).
hex2bin() {
  esc=$(awk '{ d = "0123456789abcdef"
    for (i = 1; i < length($0); i += 2)
      printf "\\%03o", (index(d, substr($0, i, 1)) - 1) * 16 + index(d, substr($0, i + 1, 1)) - 1 }')
  printf "$esc"
}

# verify_sums <tag>: SHA256SUMS in $tmp must carry a valid ed25519 signature of the pinned release key.
verify_sums() {
  [ "$verify_sig" = 1 ] || return 0
  download "$tmp/SHA256SUMS.sig" "https://github.com/$REPO/releases/download/$1/SHA256SUMS.sig" ||
    die "$1 has no SHA256SUMS.sig, so its files cannot be trusted (a release before signing needs --skip-signature)"
  sig=$(tr -d ' \n\r' < "$tmp/SHA256SUMS.sig")
  case $sig in
    *[!0-9a-f]*) die "$1 SHA256SUMS.sig is not hex" ;;
  esac
  [ ${#sig} -eq 128 ] || die "$1 SHA256SUMS.sig has the wrong length"
  printf '%s\n' "$sig" | hex2bin > "$tmp/sums.sig.bin"
  printf '%s\n' '-----BEGIN PUBLIC KEY-----' "$RELEASE_KEY_PEM" '-----END PUBLIC KEY-----' > "$tmp/release-key.pem"
  openssl pkeyutl -verify -pubin -inkey "$tmp/release-key.pem" -rawin -in "$tmp/SHA256SUMS" \
    -sigfile "$tmp/sums.sig.bin" >/dev/null 2>&1 || die "$1 SHA256SUMS signature does not verify: refusing to install"
}

# The release tag to install from: for version $2, host-v$2 when it exists, else <$1>v$2 (the older separate
# releases); without a version, the newest stable (no "-rc") host-v* or <$1>v* release (the list is newest first).
release_tag() {
  if [ -n "$2" ]; then
    if download /dev/null "https://github.com/$REPO/releases/download/host-v$2/SHA256SUMS" 2>/dev/null; then
      echo "host-v$2"
    else
      echo "$1v$2"
    fi
    return
  fi
  download - "https://api.github.com/repos/$REPO/releases?per_page=50" |
    sed -n -e 's/.*"tag_name": *"\(host-v[0-9][0-9.]*\)".*/\1/p' \
      -e 's/.*"tag_name": *"\('"$1"'v[0-9][0-9.]*\)".*/\1/p' | head -n 1
}

# Downloads <tag> asset <file> plus SHA256SUMS into $tmp and verifies the file. The names hold the version, so an old
# release cannot be passed off as a new one.
fetch() {
  tag=$1 file=$2
  base=https://github.com/$REPO/releases/download/$tag
  download "$tmp/SHA256SUMS" "$base/SHA256SUMS" || die "cannot download $tag from GitHub: check the version and the connection"
  verify_sums "$tag"
  want=$(awk -v n="$file" '{ h=$1; $1=""; sub(/^ [ *]?/, ""); if ($0 == n) { print h; exit } }' "$tmp/SHA256SUMS")
  [ -n "$want" ] || die "$file is not listed in SHA256SUMS"
  echo "downloading $file"
  if [ -t 2 ]; then
    curl -fL --proto '=https' --retry 3 --connect-timeout 20 --progress-bar -o "$tmp/$file" "$base/$file" || die "cannot download $file"
  else
    download "$tmp/$file" "$base/$file" || die "cannot download $file"
  fi
  got=$(sha256sum "$tmp/$file" | cut -d' ' -f1)
  [ "$got" = "$want" ] || die "$file checksum mismatch (expected $want, got $got): nothing was installed; run this again"
}

install_agent() {
  tag=$(release_tag agent- "$agent_version")
  [ -n "$tag" ] || die "no agent release found"
  v=${tag#*-v}
  if [ -z "$agent_version" ] && [ -x "$bin_dir/rfe" ]; then
    have=$("$bin_dir/rfe" info 2>/dev/null | sed -n 's/^version: \([0-9.]*\)$/\1/p') || have=
    [ -z "$have" ] || [ "$(printf '%s\n' "$have" "$v" | sort -V | tail -n 1)" = "$v" ] ||
      die "GitHub offers $v, which is older than the installed $have; to go back on purpose: --version $v"
  fi
  fetch "$tag" "agent-v$v-linux-$arch.tar.gz"
  mkdir -p "$tmp/agent"
  tar -C "$tmp/agent" -xzf "$tmp/agent-v$v-linux-$arch.tar.gz"
  files="rfe rfe-indexd rfe-sidecars.txt"
  for f in $files; do
    [ -f "$tmp/agent/$f" ] || die "archive is missing $f"
  done
  # Releases before the thumbnailer moved into the agent also ship rfe-thumbd; a newer one leaves it out.
  [ ! -f "$tmp/agent/rfe-thumbd" ] || files="$files rfe-thumbd"
  # A new file has no permission of its own, so port 443 is given back below.
  ! PATH="$PATH:/usr/sbin:/sbin" getcap "$bin_dir/rfe" 2>/dev/null | grep -q cap_net_bind_service || setcap=1
  # Stage every file beside its target, then rename, so an interrupted run never leaves a mixed set.
  for f in $files; do
    install -m 755 "$tmp/agent/$f" "$bin_dir/.$f.new" || die "cannot write to $bin_dir; the installed version is unchanged"
  done
  for f in $files; do
    mv -f "$bin_dir/.$f.new" "$bin_dir/$f"
  done
  [ -f "$tmp/agent/rfe-thumbd" ] || rm -f "$bin_dir/rfe-thumbd"
  rm -f "$bin_dir/rfe.bak" # what older versions of this script kept
  echo "agent $v installed to $bin_dir"
  if [ "$setcap" = 1 ]; then
    sudo setcap cap_net_bind_service=+ep "$bin_dir/rfe" ||
      echo "setcap failed, so the agent does not listen on port 443; to allow it: sudo setcap cap_net_bind_service=+ep $bin_dir/rfe"
  fi

  new=1
  for f in "$agent_data"/agent*.db; do [ ! -f "$f" ] || new=0; done
  if [ "$service" = 0 ] || ! user_systemd; then
    [ "$service" = 0 ] || echo "systemd is not available for your user, so the agent does not start by itself"
    echo "start it with: $bin_dir/rfe"
    echo "then pair a phone, in a second terminal, with: $bin_dir/rfe pair"
    [ "$new" = 0 ] || [ -z "$share_root" ] || echo "to share $share_root, start it the first time with: $bin_dir/rfe serve -roots \"$share_root\""
    return
  fi
  retire_old_agent
  # Five starts within ten seconds, an agent that failed before among them, and systemd refuses the next one.
  systemctl --user reset-failed rfe.service 2>/dev/null || true
  "$bin_dir/rfe" install
  wait_for_agent
  if [ "$new" = 0 ]; then
    [ -z "$share_root" ] || echo "--share-root only counts for a first install; choose the shared folders in RFE Desktop, Settings"
    if [ "$("$bin_dir/rfe" devices 2>/dev/null)" != "[]" ]; then
      echo "RFE $v is running; your phones stay paired"
    else # a first install that stopped halfway
      echo "RFE $v is running"
      first_run=1
    fi
    return
  fi
  first_run=1
  [ -z "$share_root" ] || share "$share_root"
  echo "phones can see: ${share_root:-$HOME/RFE Files}"
}

# The last step of a first install: the way through the firewall, then the code the phone scans.
pair_phone() {
  allow_phone
  if [ -t 1 ]; then
    echo "now scan this with the RFE app on your phone:"
    "$bin_dir/rfe" pair || echo "to pair later: $bin_dir/rfe pair"
  else
    echo "to pair a phone: $bin_dir/rfe pair"
  fi
}

# Before 1.0 the agent was called rfe-agent, with its own service on the same port.
retire_old_agent() {
  if systemctl --user cat rfe-agent.service >/dev/null 2>&1; then
    systemctl --user disable --now rfe-agent.service || true
    echo "the agent from before 1.0 was stopped; its phones have to be paired again"
  fi
  rm -f "$bin_dir/rfe-agent" "$bin_dir/rfe-agent.bak"
}

wait_for_agent() {
  tries=0
  until "$bin_dir/rfe" devices >/dev/null 2>&1; do
    tries=$((tries + 1))
    [ "$tries" -lt 40 ] || die "the agent was installed but does not answer. Its log: journalctl --user -u rfe -n 50"
    sleep 0.5
  done
}

# Replaces the default folder with the chosen one, over the agent's own local socket.
share() {
  folder=$(cd "$1" 2>/dev/null && pwd) || die "$1 is not a folder; phones see ~/RFE Files until you choose another in RFE Desktop, Settings"
  json=$(printf '%s' "$folder" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')
  curl -fsS --unix-socket "$agent_data/local/api.sock" -X PATCH -H 'Content-Type: application/json' \
    --data "{\"roots\":[\"$json\"]}" http://agent/v1/settings >/dev/null ||
    die "$folder could not be shared; phones see ~/RFE Files until you choose another in RFE Desktop, Settings"
  share_root=$folder
}

# Offers to let the phone reach the agent through this PC's firewall, on the local network only. The agent runs as the
# user and calls sudo for the firewall's own command, which it prints; it never runs as root itself.
allow_phone() {
  grep -qs '^ENABLED=yes' /etc/ufw/ufw.conf || systemctl is-active --quiet firewalld 2>/dev/null || return 0
  if "$bin_dir/rfe" firewall -dry-run 2>&1 | grep -q 'unknown command'; then # an agent before 1.0.5
    echo "this PC has a firewall: if your phone cannot connect, allow TCP port 8765 in it for your home network"
    return 0
  fi
  reply=n
  if ( : </dev/tty ) 2>/dev/null; then
    printf 'This PC has a firewall. Let phones on your home network through to RFE? This uses sudo. [Y/n] ' >/dev/tty
    read -r reply </dev/tty || reply=n
  fi
  case "$reply" in
    ""|y|Y|yes) sudo -v && "$bin_dir/rfe" firewall && return 0 ;;
  esac
  echo "phones may not reach this PC until its firewall allows it: $bin_dir/rfe firewall"
}

install_desktop() {
  tag=$(release_tag desktop- "$desktop_version")
  [ -n "$tag" ] || die "no desktop release found"
  v=${tag#*-v}
  file=RFE-Desktop_${v}_amd64.AppImage
  fetch "$tag" "$file"
  install -m 755 "$tmp/$file" "$bin_dir/.rfe-desktop.new"
  mv -f "$bin_dir/.rfe-desktop.new" "$appimage"
  mkdir -p "$apps_dir" "$icon_dir"
  download "$icon_dir/app.rfe.desktop.png" \
    "https://raw.githubusercontent.com/$REPO/$tag/desktop/src-tauri/icons/128x128.png" ||
    echo "icon download failed; the launcher entry will have no icon"
  cat > "$desktop_file" <<EOF
[Desktop Entry]
Type=Application
Name=RFE Desktop
GenericName=Remote PC control
Comment=Pin an RFE agent and manage its paired devices
Keywords=rfe;agent;remote;pc;devices;pairing;fingerprint;
Exec="$appimage"
Icon=app.rfe.desktop
Terminal=false
Categories=Utility;
StartupNotify=true
EOF
  refresh_menu
  echo "desktop $v installed: search for \"RFE Desktop\" in your app menu"
  command -v gnome-keyring-daemon >/dev/null 2>&1 || command -v keepassxc >/dev/null 2>&1 ||
    command -v kwalletd6 >/dev/null 2>&1 || command -v kwalletd5 >/dev/null 2>&1 ||
    echo "note: no Secret Service keyring found (gnome-keyring, KWallet or KeePassXC); the app cannot store secrets without one"
}

main "$@"
