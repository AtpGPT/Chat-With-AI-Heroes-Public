/** Deliberately process-memory only. Every new page/app session starts OFF. */
let enabled=false;
export const sessionWebSearch=():boolean=>enabled;
export const setSessionWebSearch=(value:boolean):void=>{enabled=value;};
