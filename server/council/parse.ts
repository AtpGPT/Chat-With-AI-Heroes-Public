import type { CouncilReplyData } from "../../shared/types.ts";
export type CouncilReply = CouncilReplyData;
const CONTROL_REASONS = {
  duplicate_key: '項目重複：同じJSONオブジェクト内に同じ項目が複数あります。',
  conflicting_json: '回答競合：異なる完全JSON文書が複数あります。',
  scan_limit: '走査上限：JSON候補が多すぎるため、未確認の回答は採用しません。',
  invalid_clarification: '必須質問形式不正：質問の要否・件数・内容の形式を確認してください。',
  invalid_control: '制御形式不正：不完全・入れ子・競合する制御情報は採用できません。',
} as const;
export class ReplyControlError extends Error {
  readonly reason: keyof typeof CONTROL_REASONS;
  constructor(message: string, reason: keyof typeof CONTROL_REASONS = 'invalid_control') {
    super(message); this.reason = reason;
  }
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 12)
    .map((item) => (item.length > 800 ? item.slice(0, 800) + "…" : item));
}

/** End index of the JSON object starting at `start`, honouring strings and escapes; -1 when unbalanced. */
function objectEnd(raw: string, start: number): number {
  let depth = 0;
  const open=raw[start],close=open==='['?']':'}';
  let inString = false;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === open) depth++;
    else if (ch === close && --depth === 0) return i;
  }
  return -1;
}

const MAX_OBJECT_STARTS = 400;

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Complete outer JSON values, last first. Never rescue children of malformed JSON. */
function candidates(raw: string): Array<{text:string;start:number;end:number}> {
  const spans:Array<{text:string;start:number;end:number}>=[];
  const next=(from:number)=>{const offset=raw.slice(from).search(/[\[{]/);return offset<0?-1:from+offset;};
  let attempts = 0;
  let i = next(0);
  for (; i >= 0 && attempts < MAX_OBJECT_STARTS; attempts++) {
    const end = objectEnd(raw, i);
    const text = end > i ? raw.slice(i, end + 1) : "";
    if (text && isJson(text)) {
      spans.push({text,start:i,end:end+1});
      i = next(end+1);
    } else if (end>=0 || i===raw.search(/\S/) || raw[i]==='[' || /^[\[{]\s*(?:"|[\[{]|$)/.test(raw.slice(i)) || /^\{[^{}]*[:,]/.test(raw.slice(i)) || /```(?:json)?\s*$/i.test(raw.slice(0,i))) {
      // A JSON-shaped outer object owns its children, even when malformed.
      // Do not mine a nested agreement from it. Unbalanced prose braces remain compatible.
      if(end<0)break;
      i=next(end+1);
    } else {
      // Prose braces or quotes before the JSON: try the next "{".
      i = next(i+1);
    }
  }
  if (attempts >= MAX_OBJECT_STARTS && i >= 0) throw new ReplyControlError('制御JSONの走査上限です', 'scan_limit');
  return spans.reverse();
}

/** Scan already valid JSON before JSON.parse can erase duplicate keys. Each object owns its key set. */
export function hasDuplicateKeys(text: string): boolean {
  const stack: Array<Set<string> | null> = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') stack.push(new Set());
    else if (ch === '[') stack.push(null);
    else if (ch === '}' || ch === ']') stack.pop();
    else if (ch === '"') {
      const start = i++;
      for (; i < text.length; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === '"') break;
      }
      let next = i + 1;
      while (/\s/.test(text[next] ?? '') && next < text.length) next++;
      const keys = stack.at(-1);
      if (text[next] === ':' && keys) {
        let key: string = JSON.parse(text.slice(start, i + 1));
        // Both spellings address the same control in legacy replies.
        if (stack.length === 1 && key === 'roadmapReviewedRevision') key = 'roadmap_reviewed_revision';
        if (keys.has(key)) return true;
        keys.add(key);
      }
    }
  }
  return false;
}

/** No body, unknown key or invalid value is copied into persistent diagnostics. */
export function replyControlDiagnostic(raw:string):string {
  const parts=[`回答形式を確認できません（${raw.length}文字）。本文・生出力は保存していません。`];
  try { parseCouncilReply(raw); }
  catch (error) { parts.push(CONTROL_REASONS[error instanceof ReplyControlError ? error.reason : 'invalid_control']); }
  const shape=(v:unknown)=>v===null?'null':Array.isArray(v)?`配列 ${v.length}件`:typeof v==='string'?`文字列 ${v.length}文字`:typeof v;
  let diagnosticCandidates: ReturnType<typeof candidates>;
  try { diagnosticCandidates = candidates(raw).slice(0,1); } catch { return parts.join('\n'); }
  for(const candidate of diagnosticCandidates){
    const value=JSON.parse(candidate.text);
    if(!value||typeof value!=='object'||Array.isArray(value))continue;
    if('clarification' in value)parts.push(`clarification: ${shape(value.clarification)}`);
  }
  return parts.join('\n');
}

/**
 * Old prose falls back to text; a malformed clarification stops instead of granting meaning.
 * 3.0.0: votes, candidates, workflow, roadmap and the §39.2 summary are no longer asked for; such keys are ignored.
 */
export function parseCouncilReply(raw: string): CouncilReply {
  const controlNames=new Set(['clarification']);
  const controls=[...raw.matchAll(/"(?:\\.|[^"\\])*"\s*:/g)].filter(m=>{try{return controlNames.has(JSON.parse(m[0].slice(0,m[0].lastIndexOf(':')).trim()));}catch{return false;}}).map(m=>m.index);
  const choices=candidates(raw);
  if (choices.some(candidate => hasDuplicateKeys(candidate.text))) throw new ReplyControlError('JSON制御項目の重複です', 'duplicate_key');
  if (new Set(choices.map(candidate => candidate.text)).size > 1) throw new ReplyControlError('制御JSON回答の競合です', 'conflicting_json');
  for (const candidate of choices) {
    let json: any;
    try {
      json = JSON.parse(candidate.text);
    } catch {
      continue;
    }
    if (!json || typeof json !== "object" || Array.isArray(json)) continue;
    // Never salvage an inner/later reply while discarding controls in a malformed outer/earlier object.
    const identical=choices.filter(c=>c.text===candidate.text);
    if(controls.some(index=>!identical.some(c=>index>=c.start&&index<c.end))) throw new ReplyControlError('回答の外に不正または競合する制御 control JSONがあります');
    let clarification: CouncilReply["clarification"];
    if ("clarification" in json && json.clarification !== null) {
      const c=json.clarification;
      if (!c || typeof c.required !== "boolean" || !Array.isArray(c.questions) || c.questions.length>3 || (c.required && c.questions.length===0) || c.questions.some((q:unknown)=>typeof q!=="string" || !q.trim() || q.length>800)) throw new ReplyControlError("不正な目的確認 control 質問です", 'invalid_clarification');
      clarification={required:c.required,questions:c.questions};
    }
    const message = typeof json.message === "string" ? json.message.trim() : "";
    const proposal = typeof json.proposal === "string" ? json.proposal.trim() : "";
    if (!message && !proposal) continue;
    return {
      message: message || proposal,
      proposal,
      // Kept for old records and the parser's own checks; 3.0.0 decides nothing from them.
      agree: json.agree === true,
      commonGround: stringList(json.common_ground ?? json.commonGround),
      openPoints: stringList(json.open_points ?? json.openPoints),
      questions: stringList(json.questions_for_user ?? json.questions),
      parseFallback: false,
      ...(clarification ? {clarification}:{}),
    };
  }
  if (controls.length) throw new ReplyControlError("不正な制御 control JSONです");
  const text = raw.trim();
  return { message: text, proposal: "", agree: false, commonGround: [], openPoints: [], questions: [], parseFallback: true };
}
