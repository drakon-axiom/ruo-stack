import {createContext,useContext,useEffect,useMemo,useState,type ReactNode} from 'react';
import type {Session} from '@supabase/supabase-js';
import {supabase,inboundAuthLink} from './supabase.js';
interface AuthCtx {
 session:Session|null;loading:boolean;linkError:string;passwordSetupRequired:boolean;passwordSetupUserId:string|null;
 authorizePasswordSetup(userId:string):void;completePasswordSetup():void;signOut():Promise<void>;
}
const Ctx=createContext<AuthCtx|null>(null);
export function AuthProvider({children}:{children:ReactNode}){
 const [session,setSession]=useState<Session|null>(null),[loading,setLoading]=useState(true);
 const [passwordSetupUserId,setSetupUserId]=useState<string|null>(null);
 const [linkError,setLinkError]=useState(inboundAuthLink.error?'This sign-in link is invalid or expired. Request a new link.':'');
 useEffect(()=>{
  let active=true;
  void (async()=>{
   try{const initialized=await supabase.auth.initialize();const {data,error}=await supabase.auth.getSession();if(!active)return;
    setSession(data.session);
    if(initialized.error||error)setLinkError('This sign-in link is invalid or expired. Request a new link.');
    if(!inboundAuthLink.hasHashedToken&&['invite','recovery'].includes(inboundAuthLink.type??'')){
     // Failed implicit callbacks may leave a different old session in storage.
     if(!initialized.error&&!error&&data.session&&inboundAuthLink.accessToken&&data.session.access_token===inboundAuthLink.accessToken)setSetupUserId(data.session.user.id);
     else setLinkError('This sign-in link is invalid or expired. Request a new link.');
    }
   }catch{if(active)setLinkError('Could not load your sign-in session. Please try again.');}
   finally{if(active)setLoading(false);}
  })();
  const {data:sub}=supabase.auth.onAuthStateChange((_event,s)=>{setSession(s);setSetupUserId(current=>current&&current!==s?.user.id?null:current);});
  return ()=>{active=false;sub.subscription.unsubscribe();};
 },[]);
 const value=useMemo<AuthCtx>(()=>({session,loading,linkError,passwordSetupRequired:!!passwordSetupUserId,passwordSetupUserId,authorizePasswordSetup:userId=>{setLinkError('');setSetupUserId(userId);},completePasswordSetup:()=>setSetupUserId(null),signOut:async()=>{setSetupUserId(null);await supabase.auth.signOut();}}),[session,loading,linkError,passwordSetupUserId]);
 return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export function useAuth(){const ctx=useContext(Ctx);if(!ctx)throw Error('useAuth outside AuthProvider');return ctx;}
