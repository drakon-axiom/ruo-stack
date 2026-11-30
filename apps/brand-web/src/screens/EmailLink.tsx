import {useEffect,useState} from 'react';
import {Link,useNavigate} from 'react-router-dom';
import type {EmailOtpType} from '@supabase/supabase-js';
import {Button,Card,Logo} from '@ruostack/ui';
import {supabase} from '../lib/supabase.js';
import {useAuth} from '../lib/auth.js';
const types=['signup','invite','recovery','magiclink','email_change','email'];
export function EmailLink(){
 const [credential]=useState(()=>{const p=new URLSearchParams(window.location.hash.slice(1));return {type:p.get('type')??'',hash:p.get('token_hash')??''};});
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[done,setDone]=useState(false);
 const {authorizePasswordSetup,loading}=useAuth();const navigate=useNavigate();
 useEffect(()=>{window.history.replaceState(null,'',window.location.pathname);},[]);
 const valid=types.includes(credential.type)&&!!credential.hash&&credential.hash.length<=2048;
 async function confirm(){if(busy||loading||!valid)return;setBusy(true);setError('');try{
  const {data,error}=await supabase.auth.verifyOtp({token_hash:credential.hash,type:credential.type as EmailOtpType});
  if(error)throw error;
  if(!data.session){setDone(true);return;}
  if(['invite','recovery'].includes(credential.type)){authorizePasswordSetup(data.session.user.id);navigate(credential.type==='invite'?'/create-password':'/reset',{replace:true});}
  else navigate('/app/account',{replace:true});
 }catch{setError('This link is invalid or expired. Request a new link and try again.');}finally{setBusy(false);}}
 return <div className="grid min-h-screen place-items-center bg-canvas px-4"><Card className="w-full max-w-sm p-7"><Logo variant="full" className="mb-6 text-accent"/><h1 className="mb-3 text-xl font-bold">{credential.type==='invite'?'Accept your invitation':credential.type==='recovery'?'Reset your password':'Confirm your email link'}</h1>{done?<p>Your email confirmation was received. If you are changing your email, check the other inbox for any additional confirmation.</p>:!valid?<p role="alert">Open the complete link from your email, or request a new one.</p>:<><p className="mb-4 text-sm">Continue to verify this email link securely.</p>{error&&<p role="alert" className="mb-3 text-danger">{error}</p>}<Button className="w-full" loading={busy} disabled={loading} onClick={()=>void confirm()}>Continue</Button></>}<div className="mt-4 flex gap-4 text-sm text-accent"><Link to="/login">Back to sign in</Link><Link to="/forgot">Request a new password link</Link></div></Card></div>;
}
