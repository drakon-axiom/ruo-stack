import {useState} from 'react';
import {Button} from '@ruostack/ui';
export interface RenderedEmail {subject:string;text:string;html:string}
export function EmailPreview({message}:{message:RenderedEmail}){
 const [mode,setMode]=useState<'html'|'text'>('html');const [width,setWidth]=useState<'desktop'|'mobile'>('desktop');
 const parsed=new DOMParser().parseFromString(message.html,'text/html');
 // Removing destinations blocks keyboard navigation as well as mouse clicks.
 parsed.querySelectorAll('a,area').forEach(link=>link.removeAttribute('href'));
 const document=`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;padding:16px;background:white;color:#111;font-family:Arial,sans-serif}a{color:#0000ee;text-decoration:underline;pointer-events:none!important}</style></head>${parsed.body.outerHTML}</html>`;
 return <article className="space-y-3 rounded border border-line p-4"><h3 className="font-semibold">Preview with sample data</h3><p>Subject: {message.subject}</p>
 <div className="flex flex-wrap gap-2"><Button variant={mode==='html'?'primary':'ghost'} aria-pressed={mode==='html'} onClick={()=>setMode('html')}>Formatted email</Button><Button variant={mode==='text'?'primary':'ghost'} aria-pressed={mode==='text'} onClick={()=>setMode('text')}>Plain text</Button>{mode==='html'&&<><Button variant="ghost" aria-pressed={width==='desktop'} onClick={()=>setWidth('desktop')}>Desktop</Button><Button variant="ghost" aria-pressed={width==='mobile'} onClick={()=>setWidth('mobile')}>Mobile</Button></>}</div>
 {mode==='text'?<pre className="whitespace-pre-wrap break-words font-sans">{message.text}</pre>:<div className="overflow-hidden rounded border border-line bg-surface p-2"><iframe title="Email preview" sandbox="" referrerPolicy="no-referrer" srcDoc={document} className="mx-auto block h-[520px] w-full border-0 bg-white" style={{maxWidth:width==='mobile'?360:720}}/></div>}
 </article>;
}
