import {createRequire} from 'node:module';
const storage=createRequire(import.meta.url)('../shared/platform-storage.cjs');
export class ManagedPathError extends Error {}
export function isPathInside(child:string,parent:string):boolean{return storage.inside(child,parent);}
/** Services pass their selected data root; the repository is not a write permission. */
export function assertManagedPath(input:string,dataRoot:string=storage.resolveLocation().dataDir):string{
 try{return storage.assertPath(input,dataRoot);}catch(error){throw new ManagedPathError((error as Error).message);}
}
