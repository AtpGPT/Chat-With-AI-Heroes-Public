import type {Turn,Vendor} from '../../../shared/types.ts';

export type PendingModels=Partial<Record<Vendor,boolean>>;
export const PENDING_MODEL_NOTICE='モデル・推論の変更を「適用」してから実行してください。';

/** Use the action's participants, which can differ from the next message's @ recipient. */
export function isModelActionPending(pending:PendingModels,action:{type:string;turn?:Turn}):boolean{
 if(!action.turn||!['continue','retry','plan'].includes(action.type))return false;
 const turn=action.turn;
 const participants:Vendor[]=turn.participants?.length?turn.participants:turn.mode==='multi'?['gpt','claude']:[turn.target??turn.lead];
 const vendors:Vendor[]=action.type==='plan'?[...participants,'gpt','claude']:participants;
 return vendors.some(v=>pending[v]);
}
