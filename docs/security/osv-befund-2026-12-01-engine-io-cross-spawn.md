---
type: Report
title: OSV-Befund 2026-12-01 — engine.io und cross-spawn gehoben, glob 13 befristet ignoriert
description: Am 2026-12-01 kamen drei Advisories hinzu, die den Scan auf core rot gemacht hätten. engine.io 6.6.10 (GHSA-v775-f652-7rv6, HIGH, Prod-Pfad über socket.io) ist per Override auf ^6.6.12 gehoben (aufgelöst 6.6.13). cross-spawn 7.0.6 (GHSA-ghv9-86vm-4v8m, CRITICAL, nur Dev) war bis 2026-12-06 ignoriert, weil der Fix 7.1.0 erst am 2026-12-05 die Karenz erfüllt; behoben per Override am 2026-12-06 (Nachtrag, panary/panary-core#1552). glob 13.0.7 (GHSA-qxr8-q827-836c, MEDIUM, nur Dev) ist wie das Geschwister-Advisory bis 2027-01-08 ignoriert.
tags: [security, supply-chain, dependencies]
status: stable
generated: { by: claude-code/sonnet-5.5, at: 2026-12-01T12:00:00.000Z }
---

# OSV-Befund 2026-12-01 — engine.io und cross-spawn gehoben, glob 13 befristet ignoriert

> Seit 2027-01-01 sind die Ausnahmen zu `glob` und `minimatch` und der Floor `glob@14` entfernt:
> [glob und minimatch behoben](osv-befund-2027-01-01-glob-minimatch-behoben.md).

## Auslöser

In panary/panary-cloud blockierte der Pre-Push-Hook `security-scan` am 2026-12-01 jeden Push
(panary/panary-cloud#2307). panary-core trägt dieselben Versionen im Lockfile, ohne Ignore. Der CI-Check
`osv-scanner (SCA)` hat keine Schwelle: Jeder Fund macht ihn rot, der lokale Hook (`--max-severity=critical`) lässt dagegen
HIGH und darunter durch. Bei der Messung kam ein dritter Fund dazu.

| Advisory | Paket | Schwere | Pfad | Fix |
| --- | --- | --- | --- | --- |
| GHSA-v775-f652-7rv6 | engine.io 6.6.10 | HIGH | **Prod**: `@feathersjs/socketio` > socket.io > engine.io (api-edge) | 6.6.12 |
| GHSA-ghv9-86vm-4v8m | cross-spawn 7.0.6 | CRITICAL | nur Dev; `pnpm why cross-spawn --prod` ist leer | 7.1.0 |
| GHSA-qxr8-q827-836c | glob 13.0.7 | MEDIUM (CVSS 6.3) | nur Dev (`@jest/reporters` unter `@nx/jest`); `pnpm why glob --prod` ist leer | 14.0.6 |

## engine.io (GHSA-v775-f652-7rv6): behoben

Der Override `engine.io` in `pnpm-workspace.yaml` stand auf `^6.6.10`, jetzt auf `^6.6.12`. Fix-Version 6.6.12 ist am
2026-11-19 erschienen, aufgelöst wird 6.6.13 (2026-11-23); beide erfüllen die 7-Tage-Karenz. Es gibt kein
`minimumReleaseAgeExclude`.

Das Lockfile ändert sich über die engine.io-Zeilen hinaus: Die neue Auflösung erzeugt zusätzliche
`supports-color`-Peer-Suffixe an vielen Paketen. Fachlich ändert sich nur engine.io; dasselbe Muster zeigte der
Pendant-Fix in panary/panary-cloud#2309.

## cross-spawn (GHSA-ghv9-86vm-4v8m): befristet ignoriert bis 2026-12-06 (historisch, behoben am 2026-12-06)

Der Fix 7.1.0 ist am 2026-11-28 18:48 UTC erschienen und erfüllt die Karenz am 2026-12-05. Ein Override darauf ließe
jede vollständige Neuauflösung mit `ERR_PNPM_NO_MATURE_MATCHING_VERSION` scheitern.

Das Risiko ist begrenzt: Der Fehler betrifft das Starten von `.bat`/`.cmd`-Dateien unter Windows mit fremdem Input.
Die Werkzeuge laufen auf macOS und Linux, die Argumente stammen aus der eigenen Konfiguration, und cross-spawn liegt nicht
im Edge-Image.

Bump und Entfernen des Ignores: panary/panary-core#1552. Die Frist darf nicht verstreichen, sonst blockiert der Scan
wieder jeden Push.

### Nachtrag 2026-12-06: behoben (panary/panary-core#1552)

Der Ignore ist entfernt, cross-spawn ist per Override gehoben. Zwei Abweichungen vom Plan:

- **cross-spawn 6.0.6 war nicht unberührt.** Der Plan nahm an, nur 7.x sei betroffen. GHSA-ghv9-86vm-4v8m gilt aber auch für 6.x
  (Fix 6.0.7), dazu kamen GHSA-m6qr-m48x-3xhh (Fix 6.0.7) und GHSA-w3gc-668g-rf8f (Fix 6.0.8, 7.x: 7.1.1). Der Ignore hatte die
  CRITICAL-ID für beide Linien abgedeckt; ohne ihn blockierte `cross-spawn@6.0.6` (`shx` > `shelljs` > `execa@1`) den Scan weiter.
- **Fix-Version 7.1.1 statt 7.1.0.** GHSA-w3gc-668g-rf8f ist erst in 7.1.1 behoben (2026-11-28 23:09 UTC, reif seit
  2026-12-05); 7.1.2 (2026-11-29 03:57 UTC) erfüllt die Karenz erst am 2026-12-06 03:57 UTC.

Overrides in `pnpm-workspace.yaml`: `cross-spawn@6: ^6.0.8` (aufgelöst 6.0.8, publiziert 2026-11-28 23:09 UTC, reif seit 2026-12-05; gleiche Major-Version, kein API-Bruch für `execa@1`)
und `cross-spawn@7: ^7.1.1` (aufgelöst 7.1.1). Es gibt kein `minimumReleaseAgeExclude`; 6.0.9/6.0.10 werden am 2026-12-06 reif und
werden vom Caret-Floor bei der nächsten Neuauflösung gezogen. Nach dem Eintrag: `node scripts/security-scan.mjs --mode=local
--max-severity=critical` meldet keinen cross-spawn-Fund und blockiert nicht mehr. Die Auflösung hat `trustPolicy: no-downgrade` bestanden (`pnpm install --no-frozen-lockfile` löste beide Versionen neu auf, kein `ERR_PNPM_TRUST_DOWNGRADE`). Pendant: panary/panary-cloud#2308.

## glob 13.0.7 (GHSA-qxr8-q827-836c): befristet ignoriert bis 2027-01-08

Die Advisory ist am 2026-12-01 veröffentlicht worden (Range >= 13.0.5, < 14.0.6). Betroffen ist allein glob 13.0.7 unter
`@jest/reporters`; glob 10.5.0 liegt außerhalb. Die Lage entspricht GHSA-3g3m-2fjr-6pw4: Der Fix liegt nur in Major 14,
ein Override über die Major-Grenze bricht die Jest-Konsumenten. Die `ignore`-Muster stammen aus der eigenen Test- und
Build-Konfiguration. Frist wie beim Geschwister-Advisory
([OSV-Befund 2026-11-27](osv-befund-2026-11-27-glob-minimatch-frist.md)).

## Messung

Nach der Änderung: `node scripts/security-scan.mjs --mode=local --max-severity=critical` meldet 0 Funde,
`osv-scanner --config osv-scanner.toml --lockfile pnpm-lock.yaml` meldet „No issues found" (7 gefilterte Advisories),
`pnpm audit --prod` meldet keine bekannten Schwachstellen. Vor der glob-Ergänzung blieb genau ein MEDIUM-Fund übrig.
