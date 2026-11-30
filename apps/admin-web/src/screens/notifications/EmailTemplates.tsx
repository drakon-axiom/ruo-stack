import {useEffect,useState} from 'react';
import {Button,Input,Field} from '@ruostack/ui';
import {api} from '../../lib/api.js';
interface Template {type:string;label:string;subject:string;body:string;version:number;custom:boolean;required?:string[]}
export function EmailTemplates(){
 const [rows,setRows]=useState<Template[]>([]);const [selected,setSelected]=useState('');const [subject,setSubject]=useState('');const [body,setBody]=useState('');const [variables,setVariables]=useState<string[]>([]);const [preview,setPreview]=useState<{subject:string;text:string}>();const [error,setError]=useState('');const [notice,setNotice]=useState('');const [busy,setBusy]=useState(false);
 function choose(t:Template){setSelected(t.type);setSubject(t.subject);setBody(t.body);setPreview(undefined);setNotice('');}
 async function load(type?:string){const r=await api<{templates:Template[];variables:string[]}>('/api/admin/email/templates');setRows(r.templates);setVariables(r.variables);const t=r.templates.find(t=>t.type===type)??r.templates[0];if(t)choose(t);}
 useEffect(()=>{void load().catch(()=>setError('Could not load templates.'));},[]);
 async function act(action:'preview'|'save'|'reset'){
  const row=rows.find(r=>r.type===selected);if(!row)return;setBusy(true);setError('');setNotice('');
  try{const data=action==='reset'?{version:row.version}:action==='preview'?{subject,body}:{subject,body,version:row.version};const r=await api<{subject:string;text:string}>(`/api/admin/email/templates/${selected}/${action}`,{method:'POST',body:data});
   if(action==='preview')setPreview(r);else{await load(selected);setNotice(action==='reset'?'Original template restored.':'Template saved. New messages will use it; already queued messages retain their original content.');}
  }catch(e){setError(e instanceof Error?e.message:'Template action failed');}finally{setBusy(false);}
 }
 return <section className="space-y-4"><h2 className="text-lg font-semibold">Email templates</h2>
 <label className="block">Message type<select aria-label="Message type" className="block w-full rounded border border-line bg-surface p-2" value={selected} disabled={busy} onChange={e=>{const r=rows.find(r=>r.type===e.target.value);if(r)choose(r);}}>{rows.map(r=><option key={r.type} value={r.type}>{r.label} — {r.custom?'custom':'original'}</option>)}</select></label>
 <p className="text-sm text-content-muted">Placeholders: {variables.map(v=>`{{${v}}}`).join(', ')}. Message formatting is escaped safely; HTML code is shown as text.</p>
 <Field label="Subject"><Input aria-label="Subject" value={subject} disabled={busy} onChange={e=>setSubject(e.target.value)}/></Field>
 <label className="block">Message<textarea aria-label="Message" className="mt-1 block min-h-64 w-full rounded border border-line bg-surface p-3" value={body} disabled={busy} onChange={e=>setBody(e.target.value)}/></label>
 <div className="flex flex-wrap gap-2"><Button disabled={!selected||busy} onClick={()=>void act('preview')}>Preview</Button><Button disabled={!selected||busy} onClick={()=>void act('save')}>Save template</Button><Button variant="ghost" disabled={!selected||busy} onClick={()=>void act('reset')}>Restore original</Button><Button variant="ghost" disabled={busy} onClick={()=>void load(selected).catch(()=>setError('Could not reload templates.'))}>Reload templates</Button></div>
 {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{preview&&<article className="rounded border border-line p-4"><h3 className="font-semibold">{preview.subject}</h3><pre className="mt-3 whitespace-pre-wrap font-sans">{preview.text}</pre></article>}
 </section>;
}
