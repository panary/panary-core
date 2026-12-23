// Migration: cloud-connection um die strukturierte Bootstrap-Ursache erweitern (core#1687).
//
// `bootstrapError` ist ein Rohtext. Der Admin-Client braucht je Ablehnungsgrund der Cloud den Code und die
// konkreten Werte (Geschaeftstage, Datensatz, Feld), um eine Anleitung zu zeigen, und der Edge den Zeitpunkt des
// naechsten automatischen Versuchs. Beides steht als JSON-Text in `bootstrapFailure` (Stringify/Parse ueber
// `getJsonFieldHooks`, wie `preflightSnapshot`).
//
// Bestandsrecords bekommen NULL: ein bereits fehlgeschlagener Bootstrap zeigt weiter den Rohtext aus
// `bootstrapError`, plus die Aktion „Erneut versuchen".
import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('cloud-connection', table => {
    table.text('bootstrapFailure').nullable()
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('cloud-connection', table => {
    table.dropColumn('bootstrapFailure')
  })
}
