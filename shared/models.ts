import type {Vendor} from './types.ts';
export const REASONING_EFFORTS=['none','minimal','low','medium','high','xhigh','max','ultra'] as const;
export type ReasoningEffort=''|typeof REASONING_EFFORTS[number];
export const REASONING_LABELS:Record<ReasoningEffort,string>={'':'標準（AI側の設定）',none:'推論なし（None）',minimal:'最小（Minimal）',low:'低（Low）',medium:'中（Medium）',high:'高（High）',xhigh:'より高い（Extra high）',max:'最大（Max）',ultra:'最高（Ultra）'};
export const BILLING_NOTICE='APIの利用料金は、接続先（Anthropic・OpenAI）のアカウントに請求されます。残高・上限は接続先のコンソールで確認してください。このアプリは自動で再試行せず、別モデルへ自動で切り替えません。';
export type ModelChoice={id:string;label:string;aliases:string[];isDefault:boolean;selectable:boolean;reason:string;reasoningEfforts:Exclude<ReasoningEffort,''>[];defaultReasoningEffort:Exclude<ReasoningEffort,''>|null};
export type ModelCatalog={vendor:Vendor;status:'ready'|'unavailable'|'unsupported';plan:string|null;checkedAt:string|null;accessEvidence:'cli_catalog';choices:ModelChoice[];detail:string};

/** SPEC v3.0 §A5 / D3-10: shown in the warning colour above the input and in the model picker. */
export const REASONING_WARNING='推論を上げると、回答まで長い時間がかかることがあります（深くでは、AIを順に3回待ちます）';
/**
 * Whether to show the reasoning warning: the level is not known to be the lowest (SPEC v3.0 §A5). With the model's list
 * (from the CLI), the lowest is the lowest of that list and 標準 uses the model's default. Without the list, or when the
 * default is unknown, only 推論なし (the lowest level there is) is known to be the lowest.
 */
export function reasoningAboveLowest(effort:ReasoningEffort|undefined,model?:{reasoningEfforts:readonly Exclude<ReasoningEffort,''>[];defaultReasoningEffort:Exclude<ReasoningEffort,''>|null}|null):boolean{
  const rank=(e:string)=>REASONING_EFFORTS.indexOf(e as never);
  if(model&&model.reasoningEfforts.length){
    const effective=effort||model.defaultReasoningEffort;
    if(!effective)return true;
    const lowest=[...model.reasoningEfforts].sort((a,b)=>rank(a)-rank(b))[0]!;
    return rank(effective)>rank(lowest);
  }
  return effort!=='none';
}
/** The model choice the settings point at ('' = the CLI default), as the model picker finds it. */
/** 3.0.1 U-05: for the reasoning warning only, the last model list the app had when the live one is not ready (never for a send check). */
export function warningChoice(live: ModelCatalog | null | undefined, remembered: ModelCatalog | null | undefined, model: string | undefined): ModelChoice | undefined {
  return choiceFor(live, model) ?? (live?.status === "ready" ? undefined : choiceFor(remembered, model));
}

export function choiceFor(catalog:ModelCatalog|null|undefined,model:string|undefined):ModelChoice|undefined{
  if(!catalog||catalog.status!=='ready')return undefined;
  const m=model??'';
  return catalog.choices.find(c=>(m&&c.id===m)||c.aliases.includes(m))??(m?undefined:catalog.choices.find(c=>c.isDefault));
}
