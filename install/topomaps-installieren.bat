@echo off
rem TopoMaps fuer Android Auto installieren (Windows)
rem Diese Datei in den entpackten platform-tools-Ordner legen und doppelklicken.
setlocal
cd /d "%~dp0"
set APK=%TEMP%\TopoMaps.apk

echo Lade neueste TopoMaps-Version ...
curl -L -s -o "%APK%" https://github.com/julianochs-gh/topomaps/releases/download/latest/TopoMaps.apk
if errorlevel 1 (echo Download fehlgeschlagen. & pause & exit /b 1)

echo.
echo Verbundene Geraete:
adb.exe devices
echo Falls dein Handy nicht als "device" erscheint: USB-Debugging-Abfrage am Handy bestaetigen und erneut starten.
echo.

echo Installiere mit Play Store als Quelle ...
adb.exe install -r -i com.android.vending "%APK%"
if errorlevel 1 (echo Installation fehlgeschlagen. & pause & exit /b 1)

echo.
adb.exe shell pm list packages -i app.topomaps
echo.
echo Fertig. Oben sollte installer=com.android.vending stehen.
echo Jetzt Android Auto "Beenden erzwingen" und TopoMaps unter "Launcher anpassen" aktivieren.
pause
