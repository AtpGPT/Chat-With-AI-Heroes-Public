import { assertManagedPath } from "./paths.ts";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";

const MIGRATIONS: string[] = [
  `
  CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE turns (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    text TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('single','multi')),
    lead TEXT NOT NULL CHECK (lead IN ('gpt','claude')),
    target TEXT CHECK (target IN ('gpt','claude')),
    purpose TEXT NOT NULL DEFAULT 'discuss' CHECK (purpose IN ('discuss','plan')),
    use_knowledge INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('running','done','error','stopped')),
    outcome TEXT,
    max_rounds INTEGER NOT NULL,
    rounds_done INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    result TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX turns_conversation ON turns(conversation_id, seq);
  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    turn_id TEXT REFERENCES turns(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    round INTEGER NOT NULL DEFAULT 0,
    author TEXT NOT NULL CHECK (author IN ('user','gpt','claude','system')),
    recipient TEXT NOT NULL CHECK (recipient IN ('user','gpt','claude','both')),
    kind TEXT NOT NULL,
    body TEXT NOT NULL,
    data TEXT,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX messages_seq ON messages(conversation_id, seq);
  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
    vendor TEXT NOT NULL,
    model TEXT,
    round INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running','ok','error','stopped')),
    error_kind TEXT,
    exit_code INTEGER,
    stderr_tail TEXT,
    usage TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT
  );
  CREATE INDEX runs_turn ON runs(turn_id);
  CREATE TABLE kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
];

export function openDatabase(path: string): DatabaseSync {
  if (path !== ":memory:") {assertManagedPath(path,dirname(path)); mkdirSync(dirname(path), { recursive: true });}
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  try { migrate(db, path); return db; } catch (error) { db.close(); throw error; }
}

export function migrate(db: DatabaseSync, path = ":memory:"): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  const latest = 4;
  if (row.user_version > latest) throw new Error("Unknown database schema version: " + row.user_version);
  if (row.user_version === latest) return;
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  if (row.user_version === 0 && tables.length) throw new Error("Unknown unversioned database schema");
  if (row.user_version > 0 && path !== ":memory:") {
    const targetVersion=row.user_version<2?2:row.user_version<3?3:4;
    let backup = path + ".before-v" + targetVersion + ".sqlite";
    for (let n=1; existsSync(backup); n++) backup = path + ".before-v" + targetVersion + "-" + n + ".sqlite";
    assertManagedPath(backup,dirname(path));
    db.exec("VACUUM INTO '" + backup.replace(/'/g,"''") + "'");
  }
  db.exec("PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE");
  try {
    if (row.user_version === 0) db.exec(MIGRATIONS[0]!);
    if(row.user_version<2){
    const schema = (db.prepare("SELECT sql FROM sqlite_master WHERE name='turns'").get() as {sql:string}).sql;
    const messages = (db.prepare("SELECT sql FROM sqlite_master WHERE name='messages'").get() as {sql:string}).sql;
    if (!schema.includes("'gpt','claude'") || !messages.includes("'gpt','claude'")) throw new Error("Unknown legacy schema");
    db.exec(schema.replace("CREATE TABLE turns", "CREATE TABLE turns_v2").replaceAll("'gpt','claude'", "'gpt','claude','gemini','grok'").replace(/\)$/, ", participants TEXT NOT NULL, implementation TEXT)"));
    db.exec("INSERT INTO turns_v2 SELECT *, CASE WHEN mode='multi' THEN '[\"gpt\",\"claude\"]' ELSE json_array(COALESCE(target,lead)) END, NULL FROM turns");
    db.exec(messages.replace("CREATE TABLE messages", "CREATE TABLE messages_v2").replaceAll("'gpt','claude'", "'gpt','claude','gemini','grok'"));
    db.exec("INSERT INTO messages_v2 SELECT * FROM messages; DROP TABLE messages; DROP TABLE turns; ALTER TABLE turns_v2 RENAME TO turns; ALTER TABLE messages_v2 RENAME TO messages; CREATE INDEX turns_conversation ON turns(conversation_id,seq); CREATE UNIQUE INDEX messages_seq ON messages(conversation_id,seq)");
    db.exec("CREATE TABLE roadmap_revisions(conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, revision INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(conversation_id,revision)); CREATE TABLE roadmap_reports(conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, revision INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(conversation_id,revision))");
    }
    if(row.user_version<3) db.exec('ALTER TABLE runs ADD COLUMN call_observation TEXT');
    if(row.user_version<4){
    // v4: turns.mode accepts 'review' (交互レビュー). CHECK cannot be altered, so the table is rebuilt with the same columns.
    const turns=(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='turns'").get() as {sql:string}|undefined)?.sql ?? "";
    const modeCheck="mode IN ('single','multi')";
    const reviewCheck="mode IN ('single','multi','review')";
    if(!/^CREATE TABLE\s+"?turns"?\s*\(/.test(turns)) throw new Error("Unknown legacy schema");
    // Rebuild only the known old CHECK; a turns table that already accepts 'review' needs no change.
    if(!(turns.split(reviewCheck).length===2 && !turns.includes(modeCheck))){
    if(turns.split(modeCheck).length!==2) throw new Error("Unknown legacy schema");
    const before=(db.prepare("SELECT COUNT(*) AS n FROM turns").get() as {n:number}).n;
    const indexes=(db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='turns' AND sql IS NOT NULL").all() as Array<{sql:string}>).map(r=>r.sql);
    db.exec(turns.replace(/^CREATE TABLE\s+"?turns"?/,"CREATE TABLE turns_v4").replace(modeCheck,"mode IN ('single','multi','review')"));
    db.exec("INSERT INTO turns_v4 SELECT * FROM turns; DROP TABLE turns; ALTER TABLE turns_v4 RENAME TO turns");
    for(const sql of indexes) db.exec(sql);
    if((db.prepare("SELECT COUNT(*) AS n FROM turns").get() as {n:number}).n!==before) throw new Error("Database migration row count mismatch");
    }
    }
    if (db.prepare("PRAGMA foreign_key_check").all().length) throw new Error("Database foreign key violation");
    db.exec("PRAGMA user_version=4; COMMIT");
  } catch(error) { db.exec("ROLLBACK"); throw error; }
  finally {db.exec("PRAGMA foreign_keys=ON");}
}

/** Run `fn` in a transaction; node:sqlite is synchronous so this is atomic within the process. */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
