/* English UI: the app is written in German; with the "English" setting every German text that
 * appears in the page (also later, via a MutationObserver) is swapped for its English version.
 * Fixed strings go through the table, variable ones through the patterns. Turn-by-turn texts are
 * produced in English directly by nav.js. */
(function () {
  "use strict";
  let lang = "de";
  try { lang = (JSON.parse(localStorage.getItem("topo.settings.v1") || "{}").lang) || "de"; } catch (e) { /* default */ }
  window.TOPO_LANG = lang;

  const T = {
    "1 cm": "1 cm", "3D beim Navigieren": "3D while navigating", "3D-Ansicht": "3D view",
    "3D-Gelände im Auto (braucht mehr Leistung)": "3D terrain in the car (needs more power)",
    "Ab Größe": "From size",
    "Ab etwa 30° beginnt Lawinengelände. Die Farben ersetzen keinen Lawinenlagebericht. Berechnet aus einem groben Höhenmodell, einzelne Hänge können abweichen.":
      "Avalanche terrain starts at about 30°. The colours do not replace an avalanche bulletin. Computed from a coarse elevation model; single slopes may differ.",
    "Abbrechen": "Cancel", "Abspielen": "Play", "Abstand": "Spacing", "Akzentfarbe": "Accent colour", "Alle": "All",
    "Als Favorit speichern": "Save as favourite", "Android Auto": "Android Auto",
    "Antippen der Karte zeigt Gefahrenstufe bzw. Neuschneemenge. Lawinendaten: avalanches.org / EAWS – immer den vollständigen Lagebericht lesen.":
      "Tap the map for the danger level or fresh snow amount. Avalanche data: avalanches.org / EAWS – always read the full bulletin.",
    "Anzeigen": "Show", "Auf Standard zurücksetzen": "Reset to defaults",
    "Aus Komoot: Tour öffnen → Teilen bzw. „GPX exportieren“ → mit TopoMaps öffnen. Die Datei landet dann direkt hier.":
      "From Komoot: open the tour → Share or “Export GPX” → open with TopoMaps. The file then lands right here.",
    "Auto": "Auto", "Darstellung": "Display", "Deckkraft": "Opacity", "Diagnoseprotokoll anzeigen": "Show diagnostic log",
    "Dorf": "Village", "Dunkel": "Dark", "Einstellungen": "Settings", "Fahrrad": "Bicycle", "Farben": "Colours", "Fein": "Fine",
    "Fertig": "Done", "Flüsse, Bäche und Seen": "Rivers, streams and lakes",
    "Flüssiger Navi-Modus (weniger Details, nähere Sichtweite)": "Smooth navigation mode (fewer details, shorter view distance)",
    "GPX-Datei importieren": "Import GPX file", "GPX-Tracks": "GPX tracks", "Geländeüberhöhung": "Terrain exaggeration",
    "Gewässer": "Water", "Gipfelnamen": "Peak names", "Gravel (unbefestigte Wege)": "Gravel (unpaved roads)", "Grob": "Coarse",
    "Großstadt": "City", "Hangneigung anzeigen": "Show slope angle", "Hell": "Light", "Hell/Dunkel im Auto": "Light/dark in the car",
    "Höhenangaben": "Elevation labels", "Höhenlinien & Gelände": "Contours & terrain", "Kartenebenen": "Map layers",
    "Kopieren": "Copy", "Lawinengefahr (heute, EAWS)": "Avalanche danger (today, EAWS)", "Leeren": "Clear",
    "Linienstärke": "Line width", "Linienstärke Höhenlinien": "Contour line width", "Modus": "Mode",
    "Mountainbike-Trails": "Mountain bike trails", "Navigation": "Navigation", "Neigung beim Erkunden": "Tilt while exploring",
    "Neigung beim Navigieren": "Tilt while navigating", "Neuschnee nächste 24 h (Open-Meteo)": "Fresh snow next 24 h (Open-Meteo)",
    "Neuschnee-Vorhersage": "Fresh snow forecast", "Norden oben": "North up", "Normal": "Normal",
    "Nur über der Schneegrenze": "Only above the snow line", "Ortsnamen": "Place names",
    "Rennrad (Radwege, Radfernwege)": "Road bike (cycle paths, long-distance routes)", "Route speichern": "Save route",
    "Schließen": "Close", "Schnee auf Bergen": "Snow on mountains", "Schneegrenze": "Snow line",
    "Schwierigkeiten stammen aus OpenStreetMap und werden ab mittlerer Zoomstufe geladen; nicht jeder Weg ist eingestuft. Ausgeschilderte Wander-, MTB- und Radrouten zeigt zusätzlich Waymarked Trails (ganz Europa).":
      "Grades come from OpenStreetMap and load from medium zoom; not every path is graded. Waymarked Trails additionally shows signposted hiking, MTB and cycle routes (all of Europe).",
    "Sonnenstand": "By the sun", "Stadt": "Town", "Start": "Start", "Straßen": "Roads", "Summe nächste 24 h": "Total next 24 h",
    "TopoMaps erscheint im Auto erst, wenn in Android Auto die Entwicklereinstellungen aktiv sind (zehnmal auf „Version“ tippen) und dort „Unbekannte Quellen“ eingeschaltet ist.":
      "TopoMaps only shows up in the car once Android Auto's developer settings are on (tap “Version” ten times) and “Unknown sources” is enabled there.",
    "Uhrzeit": "Time", "Vergrößern": "Zoom in", "Verkleinern": "Zoom out", "Wald & Lichtungen": "Forest & clearings",
    "Wandern & Rad": "Hiking & cycling", "Wanderwege": "Hiking trails", "Wie Handy": "As on the phone", "Wildwasser": "Whitewater",
    "Winter & Berg": "Winter & mountains", "Zentrieren": "Centre", "Ziel suchen": "Search destination",
    "Zoom an Tempo anpassen": "Zoom by speed", "Zoomstufe": "Zoom level", "Zu Fuß": "On foot", "über 40°": "over 40°",
    "Sprache": "Language",
    // generated in the scripts
    "(Start)": "(start)", "+ Zwischenstopp hinzufügen": "+ Add stop", "Als Favorit gespeichert": "Saved as favourite",
    "Als Start": "As start", "Alternativen und Fähren werden gesucht …": "Looking for alternatives and ferries …",
    "weitere Routen / Fähren werden gesucht …": "looking for more routes / ferries …",
    "Aufstieg nicht gefunden": "No ascent found", "Aufstieg wird geplant …": "Planning ascent …",
    "Aus Verlauf entfernen": "Remove from history", "Beenden": "End", "Die Datei enthält keinen Track": "The file contains no track",
    "Favorit entfernen": "Remove favourite", "Favorit entfernt": "Favourite removed",
    "Gestrichelt: weglos, Farbe = Hangneigung. Gelände selbst prüfen!": "Dashed: off-trail, colour = slope. Check the terrain yourself!",
    "Gipfel zu weit vom nächsten Weg entfernt": "Peak too far from the nearest path", "Höhendaten fehlen": "Elevation data missing",
    "Kein GPS verfügbar": "No GPS available", "Kein Neuschnee in 24 h": "No fresh snow in 24 h",
    "Keine gültige GPX-Datei": "Not a valid GPX file", "Kopieren nicht möglich": "Cannot copy",
    "Lawinen-Regionen nicht verfügbar": "Avalanche regions not available", "Löschen": "Delete", "Mein Standort": "My location",
    "Name der Route": "Route name", "Navigation führt zuerst zum Startpunkt": "Navigation first leads to the start point",
    "Navigieren": "Navigate", "Neuschnee": "Fresh snow", "Noch kein Standort": "No location yet",
    "Noch kein Standort – bitte GPS aktivieren oder einen Start wählen": "No location yet – turn on GPS or choose a start",
    "Noch keine Einträge – TopoMaps einmal in Android Auto öffnen.": "No entries yet – open TopoMaps in Android Auto once.",
    "Nur in der Android-App verfügbar.": "Only available in the Android app.", "Route": "Route", "Route gespeichert": "Route saved",
    "Route löschen": "Delete route", "Route neu berechnet": "Route recalculated", "Route planen": "Plan a route",
    "Route wird berechnet …": "Calculating route …", "Speicher voll – bitte alte Tracks löschen": "Storage full – please delete old tracks",
    "Sperrung": "Closure", "Stau": "Traffic jam", "Baustelle": "Roadworks", "Start gesetzt – jetzt ein Ziel wählen": "Start set – now choose a destination",
    "Start, Ziel und Zwischenstopps frei wählen": "Choose start, destination and stops freely", "Unbefestigter Weg": "Unpaved road",
    "Wege werden geladen …": "Loading trails …", "Wege-Server ausgelastet, später erneut": "Trail server busy, try again later",
    "Wildwasser-Daten nicht verfügbar": "Whitewater data not available", "Ziel erreicht": "Destination reached", "Zum Start": "To start",
    "Zwischenstopp hinzugefügt": "Stop added", "keine Angabe": "no data", "★ Favorit": "★ Favourite", "☆ Favorit": "☆ Favourite",
    "Wandern": "Hiking", "MTB": "MTB", "Gravel": "Gravel", "Rennrad": "Road bike", "Wald": "Forest", "Schnee": "Snow",
    "Hangneigung": "Slope", "Lawinen": "Avalanches", "Wolken": "Clouds", "Verlauf": "History", "Favoriten": "Favourites",
    "Gespeicherte Routen": "Saved routes", "Start suchen": "Search start", "Ort suchen": "Search place",
    "Zwischenstopp suchen": "Search stop", "Fertig ": "Done ", "schnellste": "fastest",
    "Der Routenserver antwortet gerade zu langsam – bitte nochmal versuchen": "The routing server is too slow right now – please try again",
    "Sprache / Language": "Language / Sprache",
  };

  const P = [
    [/^(\d{1,2}:\d{2}) Ankunft$/, "Arrival $1"],
    [/^(.*) \(alte Route\)$/, "$1 (previous route)"],
    [/⛴ Fähre · /, "⛴ Ferry · "],
    [/· schnellste$/, "· fastest"],
    [/\b(\d+) Staus\b/, "$1 traffic jams"], [/\b1 Stau\b/, "1 traffic jam"],
    [/\b(\d+) Sperrungen\b/, "$1 closures"], [/\b1 Sperrung\b/, "1 closure"],
    [/\b(\d+) Meldungen\b/, "$1 reports"], [/\b1 Meldung\b/, "1 report"],
    [/^(⚠ )?(Stau|Sperrung|Baustelle|Gefahr|Meldung) in (.+)$/, (m, w, k, r) => `${w || ""}${{ Stau: "Traffic jam", Sperrung: "Closure", Baustelle: "Roadworks", Gefahr: "Hazard", Meldung: "Report" }[k]} in ${r}`],
    [/^Neuschnee 24 h: (.+)$/, "Fresh snow 24 h: $1"],
    [/^(.+): (\S+) cm Schnee\/h$/, "$1: $2 cm snow/h"], [/^(.+): kein Schneefall$/, "$1: no snowfall"],
    [/^Lawinengefahr (\d) – (\S+(?: \S+)?)(.*)$/, (m, n, w, rest) => `Avalanche danger ${n} – ${{ gering: "low", "mäßig": "moderate", erheblich: "considerable", "groß": "high", "sehr groß": "very high" }[w] || w}${rest.replace("oben", "upper").replace("unten", "lower").replace("heute", "today")}`],
    [/^Stopp (\d+)$/, "Stop $1"],
    [/^Wetterdaten gerade nicht abrufbar \((.*)\)$/, "Weather data not available right now ($1)"],
    [/^Standort nicht verfügbar: (.*)$/, "Location not available: $1"],
    [/^Kein Aufstieg unter (\d+)° gefunden$/, "No ascent below $1° found"],
    [/^Nach (.+)$/, "To $1"],
    [/^(Mo|Di|Mi|Do|Fr|Sa|So)\., (\d{2}:\d{2}) Uhr$/, (m, d, t) => `${{ Mo: "Mon", Di: "Tue", Mi: "Wed", Do: "Thu", Fr: "Fri", Sa: "Sat", So: "Sun" }[d]} ${t}`],
  ];

  function tr(s) {
    if (lang !== "en" || !s) return s;
    const k = s.trim();
    if (!k) return s;
    if (Object.prototype.hasOwnProperty.call(T, k)) return s.replace(k, T[k]);
    let out = k, hit = false;
    for (const [re, rep] of P) if (re.test(out)) { out = out.replace(re, rep); hit = true; }
    return hit ? s.replace(k, out) : s;
  }

  const ATTRS = ["placeholder", "aria-label", "title"];
  function walk(node) {
    if (node.nodeType === 3) {
      const v = tr(node.nodeValue);
      if (v !== node.nodeValue) node.nodeValue = v;
      return;
    }
    if (node.nodeType !== 1 || node.tagName === "SCRIPT" || node.tagName === "STYLE" || node.tagName === "CANVAS") return;
    for (const a of ATTRS) if (node.hasAttribute(a)) { const v = tr(node.getAttribute(a)); if (v !== node.getAttribute(a)) node.setAttribute(a, v); }
    for (const c of node.childNodes) walk(c);
  }

  function start() {
    if (lang !== "en") return;
    document.documentElement.lang = "en";
    walk(document.body);
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === "characterData") walk(m.target);
        else if (m.type === "attributes") walk(m.target);
        else for (const n of m.addedNodes) walk(n);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();

  window.TopoI18n = { tr, lang: () => lang, locale: () => (lang === "en" ? "en-GB" : "de-DE") };
})();
