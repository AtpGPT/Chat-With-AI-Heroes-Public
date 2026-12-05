import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./db.ts";
import { newId, nowIso, type Vendor } from "./util.ts";
import { readCallObservation } from '../shared/provider-call.ts';
import type {BootIdentity} from '../shared/boot.ts';

import type {
  ImplementationAssignment,
  Author,
  Conversation,
  Message,
  MessageKind,
  Mode,
  Outcome,
  Purpose,
  Recipient,
  Run,
  Turn,
  TurnError,
  TurnStatus,
} from "../shared/types.ts";

export type { Author, Conversation, Message, MessageKind, Mode, Outcome, Purpose, Recipient, Run, Turn, TurnError, TurnStatus };

function parseJson(value: unknown): any {
  if (typeof value !== "string" || value === "") return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function toConversation(row: any): Conversation {
  return { id: row.id, title: row.title, createdAt: row.created_at, updatedAt: row.updated_at };
}

function toTurn(row: any): Turn {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    seq: row.seq,
    text: row.text,
    mode: row.mode,
    lead: row.lead,
    participants: parseJson(row.participants),
    implementation: parseJson(row.implementation),
    target: row.target ?? null,
    purpose: row.purpose,
    useKnowledge: row.use_knowledge === 1,
    status: row.status,
    outcome: row.outcome ?? null,
    maxRounds: row.max_rounds,
    roundsDone: row.rounds_done,
    error: parseJson(row.error),
    result: parseJson(row.result),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toMessage(row: any): Message {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    turnId: row.turn_id ?? null,
    seq: row.seq,
    round: row.round,
    author: row.author,
    recipient: row.recipient,
    kind: row.kind,
    body: row.body,
    data: parseJson(row.data),
    createdAt: row.created_at,
  };
}

function toRun(row: any): Run {
  return {
    id: row.id,
    turnId: row.turn_id,
    vendor: row.vendor,
    model: row.model ?? null,
    round: row.round,
    status: row.status,
    errorKind: row.error_kind ?? null,
    exitCode: row.exit_code ?? null,
    stderrTail: row.stderr_tail ?? null,
    usage: parseJson(row.usage),
    observation: readCallObservation(parseJson(row.call_observation)),
    startedAt: row.started_at,
    finishedAt: row.finished_at ?? null,
  };
}

/** 3.0.x 「検証結果の解析」 records (removed in 3.1.0, SPEC v3.1 D31-01). Kept only to show, refuse and delete old turns. */
export const LEGACY_VERIFY_PREFIX = "verify-v3:";
// Identify existing probe records without schema migration or title-only matching.
const CONNECTION_CHECK_SQL = `c.title = '接続の確認'
 AND (SELECT COUNT(*) FROM turns t WHERE t.conversation_id = c.id) = 1
 AND EXISTS (SELECT 1 FROM turns t WHERE t.conversation_id = c.id
   AND t.text = '接続を試す（短い確認）' AND t.mode = 'single' AND t.target = t.lead)`;

export class Store {
  readonly db: DatabaseSync;
  #observeBoot:()=>BootIdentity|null;
  #observedBoot:BootIdentity|null|undefined;
  #startedHere=false;
  #recoveryUsed=false;

  constructor(db: DatabaseSync, observeBoot:()=>BootIdentity|null=()=>null) {
    this.db = db;
    this.#observeBoot=observeBoot;
  }
  #boot():BootIdentity|null {if(this.#observedBoot===undefined){try{this.#observedBoot=this.#observeBoot();}catch{this.#observedBoot=null;}}return this.#observedBoot;}
  hasUnconfirmedCouncil(vendor:Vendor):boolean {
    for(const row of this.db.prepare("SELECT key,value FROM kv WHERE key LIKE 'council-run-pending:%' AND value <> 'null'").all() as Array<{key:string;value:string}>){
      let marker:any;try{marker=JSON.parse(row.value);}catch{return true;}
      if(!marker||!['gpt','claude','gemini','grok'].includes(marker.vendor))return true;
      if(marker.vendor!==vendor||marker.state==='running')continue;
      const boot=this.#boot();
      if(marker.boot?.machineId&&marker.boot?.bootId&&boot&&boot.machineId===marker.boot.machineId&&boot.bootId!==marker.boot.bootId){this.setKv(row.key,'null');continue;}
      if(!marker.boot&&boot)this.setKv(row.key,JSON.stringify({...marker,boot}));
      return true;
    }
    return false;
  }

  /** A crashed parent provides no evidence that the owned provider process stopped. */
  recoverInterrupted(apiProcessStopped=false): number {
    if(apiProcessStopped&&(this.#startedHere||this.#recoveryUsed))throw new Error('この保存先で開始した実行中の処理は回復できません');
    this.#recoveryUsed=true;
    const now = nowIso();
    return transaction(this.db,()=>{
      if(apiProcessStopped){
        // Only startup after the outer data lock was acquired supplies this proof.
        // The previous HTTP requests belonged to the now-dead server process.
        this.db.prepare("UPDATE kv SET value='null' WHERE key LIKE 'council-run-pending:%'").run();
        this.db.prepare("UPDATE runs SET status='error',error_kind='interrupted',finished_at=COALESCE(finished_at,?) WHERE status='running' OR error_kind='stop_unconfirmed'").run(now);
        const interrupted=this.db.prepare("SELECT id FROM turns WHERE status='running' OR CASE WHEN json_valid(error) THEN json_extract(error,'$.kind')='stop_unconfirmed' ELSE 0 END").all() as Array<{id:string}>;
        for(const row of interrupted)this.updateTurn(row.id,{status:'error',error:{kind:'interrupted',message:'前回、アプリが処理の途中で終了しました。この入力は再送されていません。必要なら、新しい入力でもう一度送信してください。'}});
        return interrupted.length;
      }
      for(const row of this.db.prepare("SELECT key,value FROM kv WHERE key LIKE 'council-run-pending:%' AND value <> 'null'").all() as Array<{key:string;value:string}>){
        let marker:any;try{marker=JSON.parse(row.value);}catch{continue;}
        if(marker?.state==='running')this.setKv(row.key,JSON.stringify({...marker,state:'stop_unconfirmed'}));
      }
      for(const run of this.db.prepare("SELECT id,vendor FROM runs WHERE status='running' OR error_kind='stop_unconfirmed'").all() as Array<{id:string;vendor:Vendor}>){
        const key='council-run-pending:'+run.id;
        if(!this.getKv(key))this.setKv(key,JSON.stringify({vendor:run.vendor,state:'stop_unconfirmed',boot:this.#boot()}));
      }
      this.db.prepare("UPDATE runs SET status='error', error_kind='stop_unconfirmed', finished_at=? WHERE status='running'").run(now);
      let changed=0;
      for(const row of this.db.prepare("SELECT id FROM turns WHERE status='running'").all() as Array<{id:string}>){
        const unknown=this.turnRuns(row.id).some(run=>run.errorKind==='stop_unconfirmed');
        this.updateTurn(row.id,{status:'error',error:unknown?{kind:'stop_unconfirmed',message:'前回のAI処理の停止を確認できません。同じPCをOS再起動してから新しい入力で確認してください。'}:{kind:'interrupted',message:'アプリの終了で中断されました。AI呼び出しの開始記録はありません。再試行できます。'}});changed++;
      }
      return changed;
    });
  }

  createConversation(title: string): Conversation {
    const now = nowIso();
    const conversation = { id: newId(), title: title.trim() || "新しいチャット", createdAt: now, updatedAt: now };
    this.db
      .prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .run(conversation.id, conversation.title, now, now);
    return conversation;
  }

  getConversation(id: string): Conversation | null {
    const row = this.db.prepare("SELECT * FROM conversations WHERE id = ?").get(id);
    return row ? toConversation(row) : null;
  }

  isConnectionCheck(id:string):boolean {
    return !!this.db.prepare(`SELECT 1 FROM conversations c WHERE c.id = ? AND ${CONNECTION_CHECK_SQL}`).get(id);
  }

  listConversations(limit = 200, includeConnectionChecks = true): Conversation[] {
    return this.db
      .prepare(`SELECT c.* FROM conversations c ${includeConnectionChecks?'':`WHERE NOT (${CONNECTION_CHECK_SQL})`} ORDER BY updated_at DESC LIMIT ?`)
      .all(limit)
      .map(toConversation);
  }

  renameConversation(id: string, title: string): void {
    this.db.prepare("UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?").run(title.trim().slice(0, 200), nowIso(), id);
  }

  deleteConversation(id: string): void {
    transaction(this.db,()=>{
      this.db.prepare("DELETE FROM kv WHERE key IN (SELECT 'council-agreement:' || id FROM turns WHERE conversation_id = ?)").run(id);
      this.db.prepare("DELETE FROM kv WHERE key IN (SELECT 'review-loop:' || id FROM turns WHERE conversation_id = ?)").run(id);
      // 3.0.0 records of the deleted conversation (the pasted evidence of a verification included).
      for (const prefix of ["council-v3:", "instruction-v3:", 'web-search:', LEGACY_VERIFY_PREFIX]) this.db.prepare("DELETE FROM kv WHERE key IN (SELECT ? || id FROM turns WHERE conversation_id = ?)").run(prefix, id);
      this.db.prepare("DELETE FROM kv WHERE key = ?").run("council-lead:" + id);
      this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
    });
  }

  touchConversation(id: string): void {
    this.db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(nowIso(), id);
  }

  searchConversations(query: string, limit = 50): Array<Conversation & { hit: string | null }> {
    const pattern = "%" + query.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
    const rows = this.db
      .prepare(
        `SELECT c.*, (
           SELECT m.body FROM messages m
           WHERE m.conversation_id = c.id AND m.body LIKE ? ESCAPE '\\'
           ORDER BY m.seq DESC LIMIT 1
         ) AS hit
         FROM conversations c
         WHERE NOT (${CONNECTION_CHECK_SQL}) AND (c.title LIKE ? ESCAPE '\\'
            OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.body LIKE ? ESCAPE '\\'))
         ORDER BY c.updated_at DESC LIMIT ?`,
      )
      .all(pattern, pattern, pattern, limit) as any[];
    return rows.map((row) => ({ ...toConversation(row), hit: row.hit ?? null }));
  }

  createTurn(input: {
    conversationId: string;
    text: string;
    mode: Mode;
    lead: Vendor;
    target: Vendor | null;
    purpose: Purpose;
    useKnowledge: boolean;
    maxRounds: number;
    participants?: Vendor[];
    implementation?: ImplementationAssignment | null;
    webSearch?:import('../shared/web-search.ts').TurnWebSearch;
  }): Turn {
    return transaction(this.db, () => {
      const now = nowIso();
      const id = newId();
      const seqRow = this.db
        .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM turns WHERE conversation_id = ?")
        .get(input.conversationId) as { seq: number };
      this.db
        .prepare(
          `INSERT INTO turns (id, conversation_id, seq, text, mode, lead, target, purpose, use_knowledge, status, max_rounds, created_at, updated_at, participants, implementation)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.conversationId,
          seqRow.seq,
          input.text,
          input.mode,
          input.lead,
          input.target,
          input.purpose,
          input.useKnowledge ? 1 : 0,
          input.maxRounds,
          now,
          now,
          JSON.stringify(input.participants ?? (input.mode === "multi" ? ["gpt", "claude"] : [input.target ?? input.lead])),
          input.implementation ? JSON.stringify(input.implementation) : null,
        );
      if(input.webSearch)this.setKv('web-search:'+id,JSON.stringify(input.webSearch));
      this.touchConversation(input.conversationId);
      return this.getTurn(id)!;
    });
  }

  getTurn(id: string): Turn | null {
    const row = this.db.prepare("SELECT * FROM turns WHERE id = ?").get(id);
    return row ? this.#turn(row) : null;
  }

  listTurns(conversationId: string): Turn[] {
    return this.db.prepare("SELECT * FROM turns WHERE conversation_id = ? ORDER BY seq").all(conversationId).map(row=>this.#turn(row));
  }

  runningTurn(conversationId: string): Turn | null {
    const row = this.db.prepare("SELECT * FROM turns WHERE conversation_id = ? AND status = 'running' LIMIT 1").get(conversationId);
    return row ? this.#turn(row) : null;
  }

  #turn(row:any):Turn{
    const turn=toTurn(row),saved=parseJson(this.getKv('web-search:'+row.id));
    if(saved&&typeof saved.enabled==='boolean'&&Number.isInteger(saved.maxUses)&&saved.maxUses>=1&&saved.maxUses<=10&&['round0','round1','round2','single'].every(k=>typeof saved.rounds?.[k]==='boolean'))turn.webSearch={enabled:saved.enabled,rounds:{round0:saved.rounds.round0,round1:saved.rounds.round1,round2:saved.rounds.round2,single:saved.rounds.single},maxUses:saved.maxUses};
    return turn;
  }

  updateTurn(
    id: string,
    patch: Partial<Pick<Turn, "status" | "outcome" | "maxRounds" | "roundsDone" | "error" | "result">>,
  ): Turn {
    const columns: string[] = [];
    const values: Array<string | number | null> = [];
    const set = (column: string, value: string | number | null) => {
      columns.push(`${column} = ?`);
      values.push(value);
    };
    if (patch.status !== undefined) set("status", patch.status);
    if (patch.outcome !== undefined) set("outcome", patch.outcome);
    if (patch.maxRounds !== undefined) set("max_rounds", patch.maxRounds);
    if (patch.roundsDone !== undefined) set("rounds_done", patch.roundsDone);
    if (patch.error !== undefined) set("error", patch.error === null ? null : JSON.stringify(patch.error));
    if (patch.result !== undefined) set("result", patch.result === null ? null : JSON.stringify(patch.result));
    set("updated_at", nowIso());
    this.db.prepare(`UPDATE turns SET ${columns.join(", ")} WHERE id = ?`).run(...values, id);
    const turn = this.getTurn(id);
    if (!turn) throw new Error(`turn not found: ${id}`);
    this.touchConversation(turn.conversationId);
    return turn;
  }

  addMessage(input: {
    conversationId: string;
    turnId: string | null;
    round: number;
    author: Author;
    recipient: Recipient;
    kind: MessageKind;
    body: string;
    data?: unknown;
  }): Message {
    return transaction(this.db, () => {
      const now = nowIso();
      const id = newId();
      const seqRow = this.db
        .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM messages WHERE conversation_id = ?")
        .get(input.conversationId) as { seq: number };
      this.db
        .prepare(
          `INSERT INTO messages (id, conversation_id, turn_id, seq, round, author, recipient, kind, body, data, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.conversationId,
          input.turnId,
          seqRow.seq,
          input.round,
          input.author,
          input.recipient,
          input.kind,
          input.body,
          input.data === undefined ? null : JSON.stringify(input.data),
          now,
        );
      this.touchConversation(input.conversationId);
      return toMessage(this.db.prepare("SELECT * FROM messages WHERE id = ?").get(id));
    });
  }

  updateMessageData(id: string, data: unknown): void {
    this.db.prepare("UPDATE messages SET data = ? WHERE id = ?").run(JSON.stringify(data), id);
  }

  listMessages(conversationId: string): Message[] {
    return this.db.prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq").all(conversationId).map(toMessage);
  }

  turnMessages(turnId: string): Message[] {
    return this.db.prepare("SELECT * FROM messages WHERE turn_id = ? ORDER BY seq").all(turnId).map(toMessage);
  }

  /** Messages created in [fromIso, toIso), oldest first, with their conversation title. */
  messagesBetween(fromIso: string, toIso: string): Array<Message & { conversationTitle: string }> {
    const rows = this.db
      .prepare(
        `SELECT m.*, c.title AS conversation_title FROM messages m
         JOIN conversations c ON c.id = m.conversation_id
         WHERE m.created_at >= ? AND m.created_at < ?
         ORDER BY m.conversation_id, m.seq`,
      )
      .all(fromIso, toIso) as any[];
    return rows.map((row) => ({ ...toMessage(row), conversationTitle: row.conversation_title }));
  }

  firstMessageTime(): string | null {
    const row = this.db.prepare("SELECT MIN(created_at) AS t FROM messages").get() as { t: string | null };
    return row.t ?? null;
  }

  startRun(input: { turnId: string; vendor: Vendor; model: string | null; round: number }): Run {
    this.#startedHere=true;
    const id = newId();
    if(this.hasUnconfirmedCouncil(input.vendor))throw new Error('前回のAI処理の停止を確認できません');
    transaction(this.db,()=>{
    this.db
      .prepare("INSERT INTO runs (id, turn_id, vendor, model, round, status, started_at) VALUES (?, ?, ?, ?, ?, 'running', ?)")
      .run(id, input.turnId, input.vendor, input.model, input.round, nowIso());
    this.setKv('council-run-pending:'+id,JSON.stringify({vendor:input.vendor,state:'running',boot:this.#boot()}));
    });
    return toRun(this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id));
  }

  finishRun(
    id: string,
    result: { status: "ok" | "error" | "stopped"; errorKind?: string | null; exitCode?: number | null; stderrTail?: string | null; usage?: unknown; model?:string|null; observation?:import('../shared/provider-call.ts').ProviderCallObservation },
  ): void {
    const observation=result.observation===undefined?null:readCallObservation(result.observation);
    if(result.observation!==undefined&&!observation)throw new Error('Invalid provider call observation');
    transaction(this.db,()=>{
    this.db
      .prepare("UPDATE runs SET status = ?, error_kind = ?, exit_code = ?, stderr_tail = ?, usage = ?, model = CASE WHEN ? THEN ? ELSE model END, call_observation = ?, finished_at = ? WHERE id = ?")
      .run(
        result.status,
        result.errorKind ?? null,
        result.exitCode ?? null,
        result.stderrTail ?? null,
        result.usage === undefined || result.usage === null ? null : JSON.stringify(result.usage),
        Object.hasOwn(result,'model')?1:0,
        result.model??null,
        observation?JSON.stringify(observation):null,
        nowIso(),
        id,
      );
      const key='council-run-pending:'+id;
      if(result.errorKind==='stop_unconfirmed'){
        const row=this.db.prepare('SELECT vendor FROM runs WHERE id=?').get(id) as {vendor:Vendor}|undefined;
        if(row)this.setKv(key,JSON.stringify({vendor:row.vendor,state:'stop_unconfirmed',boot:this.#boot()}));
      }else this.setKv(key,'null');
    });
  }

  turnRuns(turnId: string): Run[] {
    return this.db.prepare("SELECT * FROM runs WHERE turn_id = ? ORDER BY started_at").all(turnId).map(toRun);
  }

  conversationRuns(conversationId: string): Run[] {
    return this.db
      .prepare("SELECT r.* FROM runs r JOIN turns t ON t.id = r.turn_id WHERE t.conversation_id = ? ORDER BY r.started_at")
      .all(conversationId)
      .map(toRun);
  }

  getKv(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setKv(key: string, value: string): void {
    this.db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }
}
