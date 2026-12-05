import {api,token} from './api.ts';
const stableKeys=new Set(['heroes.login.id','heroes.login.theme','t3p.answerFont','t3p.sidebarCollapsed','t3p.councilDepth']);
let stable:Record<string,unknown>={};
export async function initializeStorage():Promise<void>{stable=await api<Record<string,unknown>>('/api/ui-preferences');}
// Per-viewer conveniences only (composer toggles, answer font, sidebar). Storage may be unavailable; never throw.

export function readStored<T>(key: string, fallback: T): T {
  if(stableKeys.has(key))return (stable[key]??fallback) as T;
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function writeStored(key: string, value: unknown): void {
  if(stableKeys.has(key)){stable[key]=value;void fetch('/api/ui-preferences',{method:'PUT',headers:{'x-t3p-token':token,'content-type':'application/json'},body:JSON.stringify({[key]:value}),keepalive:true}).catch(()=>{});return;}
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode or blocked storage: the setting simply is not remembered.
  }
}

export type AnswerFont = "serif" | "sans";

export function readAnswerFont(): AnswerFont {
  return readStored<string>("t3p.answerFont", "serif") === "sans" ? "sans" : "serif";
}

export function applyAnswerFont(font: AnswerFont): void {
  document.documentElement.dataset.answerFont = font;
}

export function setAnswerFont(font: AnswerFont): void {
  writeStored("t3p.answerFont", font);
  applyAnswerFont(font);
}
