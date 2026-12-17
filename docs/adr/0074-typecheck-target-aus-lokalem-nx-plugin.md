---
type: ADR
title: 'typecheck-Target aus lokalem Nx-Plugin — Build-Modus (Lib + Spec) bleibt unter nx 24 erhalten'
description: 'Das typecheck-Target kommt nicht mehr von @nx/js/typescript, sondern aus dem lokalen Plugin tools/nx-typecheck/; ein Gate prüft im abgeleiteten Graphen, dass jedes Projekt mit tsconfig.json es im Build-Modus hat. Grund ist nx 24, das den Modus nur noch im TS-Solution-Setup ableitet.'
tags: [infra, typescript, nx, ci, typecheck]
status: stable
decision: accepted
generated: { by: claude-code/sonnet-5.5, at: 2026-12-18T00:30:00Z }
---

# ADR 0074 — typecheck-Target aus lokalem Nx-Plugin

## Problem

`@nx/js/typescript` leitet das `typecheck`-Target bis nx 23 als `tsc --build tsconfig.json
--emitDeclarationOnly` ab: Solution-Modus über die Projekt-`tsconfig.json` und deren `references`, also
**Lib und Spec**. Ab nx 24 gilt das nur noch im TS-Solution-Setup (`isUsingTsSolutionSetup`: Workspaces,
Root-`tsconfig.json` mit leerem `files`/`include`, `composite` in der Basis-tsconfig). core hat es nicht
(`tsconfig.base.json`, [ADR 0021](0021-keine-ts-projekt-referenzen-ohne-solution-setup.md)). Ohne Solution-Setup
prüfen Projekte nur `tsc -p tsconfig.lib.json --noEmit` ohne `tsconfig.spec.json`, und Projekte mit
typecheckendem Build (`@nx/js:tsc`, `@angular/build:application`) verlieren das Target ganz. Es gibt keine
Plugin-Option für den alten Modus. Gemessen ist das in panary-cloud
([ADR 0111 dort](https://github.com/panary/panary-cloud/blob/main/docs/adr/0111-typecheck-target-aus-lokalem-nx-plugin.md),
panary/panary-cloud#2635); für core ist die Abweichung erwartet und wird mit dem nx-24-Upgrade
(panary/panary-core#1531) nachgemessen.

In core läuft `typecheck` hart in der CI (`nx affected -t lint,test,typecheck,build`) und ohne Baseline. Ein
Projekt ohne Target fiele dort nicht auf: `nx affected` überspringt es wortlos
([nx-typecheck-target.md](../infrastructure/nx-typecheck-target.md), api-edge-Vorfall 2026-08-14).

## Entscheidung

- `@nx/js/typescript` bekommt in `nx.json` `typecheck: false` (der `build`-Teil bleibt).
- Das lokale Plugin `tools/nx-typecheck/index.cjs` leitet das Target im alten Zuschnitt ab und bildet die
  Ableitung von `@nx/js/typescript` 23.3.1 nach: Kommando `tsc --build tsconfig.json --emitDeclarationOnly`,
  `dependsOn` `^typecheck` (davor `build`, wenn das Projekt eine `tsconfig.lib.json` hat), Outputs je intern
  referenzierter Config aus `outDir` plus `tsbuildinfo`, `syncGenerators` unverändert (`sync.disabledTaskSyncGenerators`
  in `nx.json` schaltet `@nx/js:typescript-sync` weiter ab). `noEmit`-Configs behalten das laute `echo`-Ersatzkommando,
  auf das das Gate anschlägt — kein stilles Fehlen.
- Die `inputs` sind bis auf extern referenzierte Configs eine Obermenge der bisherigen: das ganze Projekt
  (`default`), `tsconfig.base.json`, die erzeugten Deklarationen der Abhängigkeiten, die Compilerversion
  (`tsc --version`), ohne die eigene `tsbuildinfo`.
- Das Gate `scripts/typecheck-target-gate.mjs` (CI-Schritt „typecheck-Target-Gate“) prüft den abgeleiteten
  Graphen: Jedes Projekt mit `tsconfig.json` hat ein `typecheck`-Target mit diesem Kommando, `^typecheck` und
  Outputs, die jeden `outDir` der Referenzen abdecken. Es teilt mit dem Plugin die Annahme, dass eine Referenz
  unterhalb des Projektverzeichnisses intern ist; `build` in `dependsOn`, `syncGenerators` und `inputs` prüft es
  nicht. Eine künftige nx-Version, die das Target ändert oder weglässt, macht die CI rot, statt die Abdeckung zu
  verkleinern.

## Konsequenzen

- Der Build-Modus mit Spec-Prüfung bleibt unter nx 23 und nx 24 gleich: unter nx 23.3.1 stimmen 86 von 86
  Targets (Kommando, `dependsOn`, `outputs`, `syncGenerators`, `cwd`) mit dem Stand vor der Umstellung überein; der
  Vergleich unter nx 24.1.1 steht im Upgrade-PR (panary/panary-core#1531).
- Das Plugin ist eigener Code: ändert eine nx-Version `createNodesV2` oder die Graph-Form, bricht es dort — das
  Gate und die Selbsttests (`scripts/typecheck-target-gate.spec.mjs`) zeigen es.
- `getOutputs` aus `@nx/js/typescript` ist nicht exportiert und wurde nachgebaut; Abweichungen bei exotischen
  tsconfigs (`outFile`, `tsBuildInfoFile`) sind im Selbsttest nicht abgedeckt, im Bestand gibt es sie nicht.
- Die Inputs sind weiter gefasst als beim Original (das ganze Projekt statt einer Dateiliste); das kann einzelne
  Cache-Treffer kosten, nie falsche Treffer. Bestandscaches vor der Umstellung treffen nicht mehr (andere
  Task-Hashes).
- Vom Original abweichend: `build` steht in `dependsOn`, sobald eine `tsconfig.lib.json` existiert (das Original
  prüft zusätzlich die `package.json`-Entry-Points); `next.config.*`-Projekte werden nicht übersprungen und
  `nx.addTypecheckTarget: false` wird nicht ausgewertet. Im Repo tritt nichts davon auf.
