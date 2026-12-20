import { defineConfig } from 'vitest/config'
import { panaryVitestPlugins } from '../../tools/vitest/panary-vitest'
import { join } from 'path'

export default defineConfig(() => ({
  resolve: {
    tsconfigPaths: true,
  },
  root: __dirname,
  cacheDir: '../../node_modules/.vite/apps/api-edge',
  // Resolver + Waechter (enforce: 'pre') laufen vor Vites tsconfig-Aufloesung (tools/vitest/panary-vitest.ts).
  plugins: [...panaryVitestPlugins()],
  test: {
    name: 'api-edge',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['{src,test,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    // Legt data/ an und migriert die Test-DB einmalig vor dem Worker-Start —
    // verhindert das Erst-Migrations-Race paralleler Worker (CI: frisches data/).
    globalSetup: ['./test/global-setup.ts'],
    // Alle Testdateien teilen sich EINE SQLite-Datei (siehe env.SQLITE_PATH).
    // Mehrere Suites treffen Aussagen ueber globalen Tabellen-Zustand — z.B.
    // prueft close-day-outbox-guard das Verhalten OHNE CONNECTED-Connection,
    // waehrend set-emergency-override genau so eine anlegen muss. Parallel
    // laufend sehen sie gegenseitig ihre Zeilen und flaken.
    //
    // Sauberer waere eine DB pro Datei; das geht in Vitest nicht per File
    // (env ist global). Bis dahin: deterministisch statt schnell — die Suite
    // liegt ohnehin im Sekundenbereich.
    fileParallelism: false,
    // Die Integrationstests unter test/ importieren src/app: node-config braucht den
    // Config-Pfad (cwd des Vitest-Workers ist der Workspace-Root, nicht apps/api-edge)
    // und eine eigene SQLite-Datei, damit Testlaeufe nie die Dev-Datenbank anfassen.
    env: {
      NODE_CONFIG_DIR: join(__dirname, 'config'),
      SQLITE_PATH: join(__dirname, 'data', 'api-edge.test.sqlite'),
      // Seit #323 traegt `config/default.json` keinen Secret-Platzhalter mehr:
      // Das JWT-Secret hat genau eine Quelle, die Umgebung. Die Tests setzen
      // es deshalb hier statt in einer Config-Datei — sonst gaebe es doch
      // wieder einen zweiten Weg, und der Guard in main.ts prueft den falschen.
      //
      // Bewusst ein lesbarer Satz statt Zufallszeichen: Der Wert muss nur lang
      // genug sein, und ein hochentropischer String an dieser Stelle waere fuer
      // gitleaks (und fuer jeden Leser) von einem echten Secret nicht zu
      // unterscheiden. Kein `randomBytes` — die Worker muessen alle denselben
      // Schluessel benutzen, sonst gilt ein in Worker A signiertes JWT in B nicht.
      FEATHERS_SECRET: 'vitest-api-edge-jwt-signing-key-not-a-secret',
      // Seit #1499 ist der Schluessel fuer den cloudToken Pflicht: Der Cipher schreibt ohne ihn keinen Token
      // mehr (kein Klartext-Fallback), und main.ts bricht den Boot ab. Wie beim Secret ein lesbarer Satz
      // (>= 32 Zeichen, fuer gitleaks nicht von einem echten Schluessel zu trennen waere Zufall), fest, damit
      // alle Worker denselben Wert benutzen. Specs, die den Fall "fehlt" pruefen, loeschen ihn selbst.
      EDGE_TOKEN_ENCRYPTION_KEY: 'vitest-api-edge-token-encryption-key-not-a-secret',
    },
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../coverage/apps/api-edge',
      provider: 'v8' as const,
    },
  },
}))
