# TopoMaps

Eine dunkle Navigationskarte, die nur zwei Dinge zeigt: **Höhenlinien und Straßen**. Sie läuft auf dem Handy und in **Android Auto**, mit Zielsuche und Turn-by-Turn-Navigation.

## Installieren

1. Auf dem Handy die neueste APK unter **Releases → latest → `TopoMaps.apk`** herunterladen.
2. Öffnen und „Installation aus unbekannten Quellen“ für den Browser erlauben.
3. App einmal öffnen und den Standortzugriff erlauben.

### Android Auto freischalten (einmalig)

Android Auto zeigt nur Apps aus dem Play Store an, solange man das nicht umstellt:

1. Android Auto öffnen (Einstellungen → Verbundene Geräte → Android Auto).
2. Ganz unten zehnmal auf **Version** tippen und den Entwicklermodus bestätigen.
3. Oben rechts im Menü **Entwicklereinstellungen** öffnen und **Unbekannte Quellen** aktivieren.
4. Unter **Launcher anpassen** sicherstellen, dass TopoMaps aktiviert ist.

Danach steht TopoMaps im Auto im App-Launcher.

## Bedienung

**Handy:** Ziel unten eingeben, aus Favoriten/Verlauf wählen oder lange auf die Karte drücken → Auto, Fahrrad oder zu Fuß wählen → *Start*. Mit dem Stern speicherst du Favoriten.
**Auto:** Lupe → Favoriten, letzte Ziele oder Suche → Route → *Los*. Mit den Kartentasten zoomen, verschieben (Pan) und zentrieren.

## Woher die Daten kommen

| Was | Quelle |
| --- | --- |
| Straßen und Straßennamen | [OpenFreeMap](https://openfreemap.org), © OpenStreetMap-Mitwirkende |
| Höhenmodell | [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen, Terrarium) |
| Höhenlinien | auf dem Gerät berechnet mit [maplibre-contour](https://github.com/onthegomap/maplibre-contour) |
| Routing + Tempolimits | [FOSSGIS OSRM](https://routing.openstreetmap.de) (Auto, Fahrrad, zu Fuß; Tempolimits aus OSM) |
| Staus, Sperrungen | [Autobahn GmbH API](https://verkehr.autobahn.de/o/autobahn/) (nur deutsche Autobahnen) |
| Suche | [Photon](https://photon.komoot.io) von komoot |

Alle Dienste sind kostenlos und ohne API-Schlüssel, aber für private Nutzung gedacht. Offline geht es nicht. Karte, Routing und Suche brauchen eine Internetverbindung.

## Aufbau

```
app/src/main/assets/map/   Web-Karte (MapLibre GL JS), Kartenstil, Suche, Routing
  index.html, app.css      Handy-Oberfläche (im Auto ausgeblendet: ?mode=car)
  style.js                 Dunkler Stil: Höhenlinien + Straßen
  nav.js                   Routing, Geocoding, Fortschritt, deutsche Ansagen
  map.js                   Karte, Kamera, Handy-UI, JS-API für Android Auto
app/src/main/java/app/topomaps/
  MainActivity.kt          Handy: WebView mit der Web-Karte
  car/                     Android Auto (Car App Library, Kategorie NAVIGATION)
    CarMapRenderer.kt      Zeichnet die Web-Karte über VirtualDisplay + Presentation auf die Auto-Fläche
    NavController.kt       Navigationszustand, Neuberechnung, Trip-Updates
    Screens.kt             Karte/Navigation, Suche, Routenvorschau
  nav/                     Routing, Suche, Fortschritt, GPS (Kotlin)
```

Die gleiche Web-Karte läuft auf dem Handy, im Auto und als Web-Prototyp über GitHub Pages.

## Bauen

Jeder Push auf `main` baut über GitHub Actions eine APK und veröffentlicht sie als Release `latest`. Lokal: `./gradlew assembleRelease` (Android SDK nötig).

Ohne eigenen Schlüssel signiert der Build mit einem Debug-Schlüssel, der im Actions-Cache liegt. Wenn dieser Cache verfällt, muss die App einmal deinstalliert werden. Für dauerhaft gleiche Signaturen diese Repository-Secrets setzen: `TOPO_KEYSTORE_BASE64`, `TOPO_KEYSTORE_PASSWORD`, `TOPO_KEY_ALIAS`, `TOPO_KEY_PASSWORD`.
