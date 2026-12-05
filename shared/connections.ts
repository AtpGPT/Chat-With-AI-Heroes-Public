import type {Vendor} from './types.ts';
export type ConnectionState={vendor:Vendor;phase:'idle'|'connecting'|'checking'|'connected'|'cancelled'|'error'|'unsupported'|'stop_unconfirmed';detail:string;url?:string;startedAt?:number;acceptsCode?:boolean;attemptId?:string};
