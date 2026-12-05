import type { UsageReport } from '../../shared/usage-statistics.ts';

export function validateUsage(report:UsageReport):void {
  if (!report || typeof report.id!=='string' || !report.id || typeof report.requestId!=='string' || !report.requestId || typeof report.scope!=='string' || !report.scope || !['delta','cumulative'].includes(report.mode) || (report.includesChildren!==null&&typeof report.includesChildren!=='boolean') || (report.parentScope!==null && typeof report.parentScope!=='string') || !report.values || Array.isArray(report.values) || report.parentScope===report.scope) throw new Error('利用量の形式が不正です');
  for (const [key,value] of Object.entries(report.values)) if (!/^[a-zA-Z][a-zA-Z0-9_]{0,60}$/.test(key) || (value!==null && (typeof value!=='number' || !Number.isFinite(value) || value<0))) throw new Error('利用量の値が不正です');
}

/** Only comparable reported fields. An absent/unknown field is never converted to zero. */
export function usageSummary(reports:UsageReport[]):{values:Record<string,number|null>;excludedScopes:string[];scopes:string[]} {
  const ids=new Set<string>();const scopes=new Map<string,UsageReport[]>();
  for (const report of reports) {
    validateUsage(report);
    const key=report.scope+':'+report.id;
    if (ids.has(key)) continue;
    ids.add(key);const list=scopes.get(report.scope)??[];list.push(report);scopes.set(report.scope,list);
  }
  const excludedScopes:string[]=[];
  const included:UsageReport[][]=[];
  for (const [scope,list] of scopes) {
    let parent=list.at(-1)!.parentScope;const seen=new Set<string>([scope]);let covered=false;
    while(parent && !seen.has(parent)) {
      seen.add(parent);const ancestor=scopes.get(parent)?.at(-1);
      if(ancestor?.includesChildren){covered=true;break;}parent=ancestor?.parentScope??null;
    }
    if(covered)excludedScopes.push(scope);else included.push(list);
  }
  const keys=new Set(included.flatMap(list=>list.flatMap(r=>Object.keys(r.values))));
  const values:Record<string,number|null>={};
  for(const field of keys){
    let total=0;let known=!(included.length>1&&included.some(list=>list.at(-1)!.includesChildren===null));
    for(const list of included){
      const modes=new Set(list.map(r=>r.mode));
      const entries=modes.size===1 && list[0]!.mode==='cumulative'?[list.at(-1)!]:list;
      if(modes.size!==1){known=false;break;}
      for(const r of entries){const value=r.values[field];if(typeof value!=='number'){known=false;break;}total+=value;}
    }
    values[field]=known?total:null;
  }
  return {values,excludedScopes,scopes:[...scopes.keys()]};
}
