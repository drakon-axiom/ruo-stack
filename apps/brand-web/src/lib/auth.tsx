import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase,inboundAuthLink } from './supabase.js';

interface AuthCtx {
  session: Session | null;
  loading: boolean;
  passwordSetupRequired: boolean;
  linkError: string;
  completePasswordSetup(): void;
  signOut(): Promise<void>;
}

const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [passwordSetupRequired,setPasswordSetupRequired]=useState(()=>['invite','recovery'].includes(inboundAuthLink.type??''));
  const [linkError,setLinkError]=useState(()=>inboundAuthLink.error?'This sign-in link is invalid or expired. Request a new link.':'');

  useEffect(() => {
    let active=true;
    supabase.auth.getSession().then(({data,error})=>{if(!active)return;setSession(data.session);if(error)setLinkError('This sign-in link is invalid or expired. Request a new link.');setLoading(false);}).catch(()=>{if(active){setSession(null);setLoading(false);setLinkError('Could not load your sign-in session. Please try again.');}});
    const { data: sub } = supabase.auth.onAuthStateChange((event,s)=>{setSession(s);if(event==='PASSWORD_RECOVERY')setPasswordSetupRequired(true);if(event==='SIGNED_OUT')setPasswordSetupRequired(false);});
    return () => {active=false;sub.subscription.unsubscribe();};
  }, []);

  const value = useMemo<AuthCtx>(
    () => ({
      session,
      loading,
      passwordSetupRequired,linkError,completePasswordSetup:()=>setPasswordSetupRequired(false),
      signOut: async () => {
        await supabase.auth.signOut();
      },
    }),
    [session, loading,passwordSetupRequired,linkError],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
