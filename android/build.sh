#!/usr/bin/env bash
# Construit l'APK de debug et le copie dans android/build/, hors du dist web.
set -euo pipefail

cd "$(dirname "$0")"

GRADLE_BIN="${GRADLE_BIN:-}"
if [ -z "$GRADLE_BIN" ]; then
    if command -v gradle >/dev/null 2>&1; then
        GRADLE_BIN="$(command -v gradle)"
    elif [ -x "$HOME/.gradle/wrapper/dists/gradle-9.8.1-bin/a2l6ltp3k1vth6lwipzm5p2jp/gradle-9.8.1/bin/gradle" ]; then
        GRADLE_BIN="$HOME/.gradle/wrapper/dists/gradle-9.8.1-bin/a2l6ltp3k1vth6lwipzm5p2jp/gradle-9.8.1/bin/gradle"
    else
        echo "Gradle 9.x introuvable. Définir GRADLE_BIN=/chemin/vers/gradle." >&2
        exit 1
    fi
fi

if [ ! -f local.properties ]; then
    SDK_DIR="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
    if [ ! -d "$SDK_DIR/platforms" ]; then
        echo "SDK Android introuvable. Créer android/local.properties avec sdk.dir=..." >&2
        exit 1
    fi
    printf 'sdk.dir=%s\n' "$SDK_DIR" > local.properties
fi

"$GRADLE_BIN" :app:assembleDebug --no-daemon --console=plain

APK="app/build/outputs/apk/debug/app-debug.apk"
DEST="build/nightlight-deck.apk"
mkdir -p "$(dirname "$DEST")"
cp "$APK" "$DEST"

echo
echo "APK : $(cd "$(dirname "$DEST")" && pwd)/$(basename "$DEST")"
echo "Taille : $(wc -c < "$DEST") octets"
