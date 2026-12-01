import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {it,expect} from 'vitest';
it('loads the shared package and API entry graph with native Node TypeScript',()=>{
 const shared=new URL('../../../../packages/shared/src/index.ts',import.meta.url).href;
 const app=new URL('../../src/app.ts',import.meta.url).href;
 expect(()=>execFileSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',`await import(${JSON.stringify(shared)});await import(${JSON.stringify(app)});`],{cwd:fileURLToPath(new URL('../../',import.meta.url)),stdio:'pipe'})).not.toThrow();
});
