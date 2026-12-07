#!/bin/sh
# TopoMaps fuer Android Auto installieren (macOS / Linux)
# Diese Datei in den entpackten platform-tools-Ordner legen und dort ausfuehren:  sh topomaps-installieren.sh
set -e
cd "$(dirname "$0")"
APK="${TMPDIR:-/tmp}/TopoMaps.apk"
echo "Lade neueste TopoMaps-Version ..."
curl -L -s -o "$APK" https://github.com/julianochs-gh/topomaps/releases/download/latest/TopoMaps.apk
echo; echo "Verbundene Geraete:"; ./adb devices
echo "Installiere mit Play Store als Quelle ..."
./adb install -r -i com.android.vending "$APK"
echo; ./adb shell pm list packages -i app.topomaps
echo; echo "Fertig. Oben sollte installer=com.android.vending stehen."
echo "Jetzt Android Auto 'Beenden erzwingen' und TopoMaps unter 'Launcher anpassen' aktivieren."
