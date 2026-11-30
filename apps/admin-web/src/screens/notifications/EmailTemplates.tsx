import {EmailPreview,type RenderedEmail} from './EmailPreview.js';
import {useEffect,useState} from 'react';
import {Button,Input,Field} from '@ruostack/ui';
import {api} from '../../lib/api.js';
type Audience='customer'|'admin'|'both';
const audienceLabels:Record<Audience,string>={customer:'Customer',admin:'Backend / admin',both:'Customer + backend/admin'};
interface Template {audience:Audience;recipients:string;type:string;label:string;subject:string;body:string;htmlBody:string;version:number;custom:boolean;required?:string[]}
export function EmailTemplates(){
 const [audience,setAudience]=useState<Audience|'all'>('all');
 const matches=(t:Template,filter:Audience|'all')=>filter==='all'||t.audience===filter||(t.audience==='both'&&filter!=='both');
 const [rows,setRows]=useState<Template[]>([]);const [selected,setSelected]=useState('');const [subject,setSubject]=useState('');const [body,setBody]=useState('');const [htmlBody,setHtmlBody]=useState('');const [variables,setVariables]=useState<string[]>([]);const [preview,setPreview]=useState<RenderedEmail>();const [error,setError]=useState('');const [notice,setNotice]=useState('');const [busy,setBusy]=useState(false);
 function choose(t:Template){setSelected(t.type);setSubject(t.subject);setBody(t.body);setHtmlBody(t.htmlBody);setPreview(undefined);setNotice('');}
 async function load(type?:string){const r=await api<{templates:Template[];variables:string[]}>('/api/admin/email/templates');setRows(r.templates);setVariables(r.variables);const t=r.templates.find(t=>t.type===type&&matches(t,audience))??r.templates.find(t=>matches(t,audience));if(t)choose(t);}
 useEffect(()=>{void load().catch(()=>setError('Could not load templates.'));},[]);
 async function act(action:'preview'|'save'|'reset'){
  const row=rows.find(r=>r.type===selected);if(!row)return;setBusy(true);setError('');setNotice('');
  try{const data=action==='reset'?{version:row.version}:action==='preview'?{subject,body,htmlBody}:{subject,body,htmlBody,version:row.version};const r=await api<RenderedEmail>(`/api/admin/email/templates/${selected}/${action}`,{method:'POST',body:data});
   if(action==='preview')setPreview(r);else{await load(selected);setNotice(action==='reset'?'Original template restored.':'Template saved. New messages will use it; already queued messages retain their original content.');}
  }catch(e){setError(e instanceof Error?e.message:'Template action failed');}finally{setBusy(false);}
 }
 async function copyVariable(variable:string){try{if(!navigator.clipboard)throw Error('Clipboard unavailable');await navigator.clipboard.writeText(`{{${variable}}}`);setNotice(`Copied {{${variable}}}.`);}catch{setError('Could not copy. Select and copy the placeholder manually.');}}
 const current=rows.find(r=>r.type===selected);
 function filterAudience(value:Audience|'all'){setAudience(value);if(current&&matches(current,value))return;const next=rows.find(r=>matches(r,value));if(next)choose(next);else{setSelected('');setSubject('');setBody('');setHtmlBody('');setPreview(undefined);}}
 return <section className="space-y-4"><h2 className="text-lg font-semibold">Email templates</h2>
 <label className="block">Audience<select aria-label="Audience" className="block w-full rounded border border-line bg-surface p-2" value={audience} disabled={busy} onChange={e=>filterAudience(e.target.value as Audience|'all')}><option value="all">All audiences</option><option value="customer">Customer emails (including shared)</option><option value="admin">Backend / admin emails (including shared)</option><option value="both">Shared customer + backend/admin emails</option></select></label>
 <label className="block">Message type<select aria-label="Message type" className="block w-full rounded border border-line bg-surface p-2" value={selected} disabled={busy} onChange={e=>{const r=rows.find(r=>r.type===e.target.value);if(r)choose(r);}}>{rows.filter(r=>matches(r,audience)).map(r=><option key={r.type} value={r.type}>{audienceLabels[r.audience]} — {r.label} — {r.custom?'custom':'original'}</option>)}</select></label>
 {current&&<div className="rounded border border-line bg-surface p-3"><p className="font-semibold">Audience: {audienceLabels[current.audience]}</p><p className="text-sm text-content-muted">Recipients: {current.recipients}</p>{current.audience==='both'&&<p className="mt-1 text-sm text-content-muted">This template is shared. Edits apply to both customer and backend/admin messages.</p>}</div>}
 <div className="space-y-2"><p className="text-sm text-content-muted">Click a placeholder to copy it, then paste it into your template.</p><div className="flex flex-wrap gap-2">{variables.map(v=><Button key={v} variant="ghost" size="sm" aria-label={`Copy {{${v}}}`} onClick={()=>void copyVariable(v)}><code>{`{{${v}}}`}</code></Button>)}</div></div>
 <Field label="Subject"><Input aria-label="Subject" value={subject} disabled={busy} onChange={e=>{setSubject(e.target.value);setPreview(undefined);}}/></Field>
 <label className="block">HTML body<textarea aria-label="HTML body" spellCheck={false} className="mt-1 block min-h-80 w-full rounded border border-line bg-surface p-3 font-mono text-xs leading-relaxed" value={htmlBody} disabled={busy} onChange={e=>{setHtmlBody(e.target.value);setPreview(undefined);}}/></label>
 <p className="text-sm text-content-muted">Tables, headings, images, links and inline styles are supported. Unsupported markup is removed. A plain-text version is generated automatically. For action links, use <code>{'<a href="{{action_url}}">Open RUOStack</a>'}</code>.</p>
 <div className="flex flex-wrap gap-2"><Button disabled={!selected||busy} onClick={()=>void act('preview')}>Preview</Button><Button disabled={!selected||busy} onClick={()=>void act('save')}>Save template</Button><Button variant="ghost" disabled={!selected||busy} onClick={()=>void act('reset')}>Restore original</Button><Button variant="ghost" disabled={busy} onClick={()=>void load(selected).catch(()=>setError('Could not reload templates.'))}>Reload templates</Button></div>
 {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{preview&&<EmailPreview message={preview}/>}
 </section>;
}
