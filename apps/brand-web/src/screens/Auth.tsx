import {useAuth} from '../lib/auth.js';
import { useEffect,useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { signupBrand, ApiError } from '../lib/api.js';
import { Button, Card, InlineAlert, Input, Logo } from '@ruostack/ui';

/* Auth shell. This used to be light-only (the old "light auth, dark app"
 * pattern) and still carried a hard-coded white card and slate text, so in dark
 * mode the fields rendered as near-black boxes on a white card. It now follows
 * the theme like everything else. */
function AuthShell({
  title,
  children,
  footer,
}: {
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div className="grid min-h-screen place-items-center bg-canvas px-4 py-10">
      <Card className="w-full max-w-sm p-7">
        <div className="mb-6">
          <Logo variant="full" className="text-accent" />
        </div>
        <h1 className="mb-1 text-xl font-bold text-content">{title}</h1>
        <p className="mb-5 text-sm text-content-muted">Research-use-only fulfillment platform.</p>
        {children}
        {footer && <div className="mt-5 text-center text-sm text-content-muted">{footer}</div>}
      </Card>
    </div>
  );
}

function Err({ msg }: { msg: string }) {
  if (!msg) return null;
  return (
    <div className="mb-4">
      <InlineAlert tone="danger">{msg}</InlineAlert>
    </div>
  );
}

export function Signup() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [fullName, setFullName] = useState('');
  const [brandName, setBrandName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmMsg, setConfirmMsg] = useState('');
  const ref = params.get('ref') ?? undefined;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      await signupBrand({ full_name: fullName, brand_name: brandName, email, password, ref });
      setConfirmMsg('Account created. Check your email to confirm your address, then sign in with the password you chose or an email sign-in link.');
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : 'Signup failed');
    } finally {
      setBusy(false);
    }
  }

  if (confirmMsg) {
    return (
      <AuthShell title="Almost there" footer={<Link className="text-accent" to="/login">Go to sign in</Link>}>
        <p className="text-sm text-content-muted">{confirmMsg}</p>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Create your account" footer={<>Already have one? <Link className="text-accent" to="/login">Sign in</Link></>}>
      <Err msg={err} />
      <form onSubmit={submit} className="space-y-3">
        {ref && <div className="rounded-lg bg-accent/10 px-3 py-2 text-xs text-accent">Referral code applied: {ref}</div>}
        <Input placeholder="Full name" value={fullName} onChange={(e) => setFullName(e.target.value)} required />
        <Input placeholder="Research company name" value={brandName} onChange={(e) => setBrandName(e.target.value)} required />
        <Input type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <Input type="password" placeholder="Password (8+ chars)" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
        <Button className="w-full" loading={busy}>Create account</Button>
        <p className="text-center text-2xs text-content-faint">No card required. Research use only.</p>
      </form>
    </AuthShell>
  );
}

export function Login() {
  const navigate=useNavigate();const {session,loading,linkError,passwordSetupRequired}=useAuth();
  const [email,setEmail]=useState(''),[password,setPassword]=useState(''),[err,setErr]=useState(''),[busy,setBusy]=useState(false),[sent,setSent]=useState(false);
  useEffect(()=>{if(!loading&&session&&!linkError)navigate(passwordSetupRequired?'/create-password':'/app/account',{replace:true});},[loading,session,linkError,passwordSetupRequired,navigate]);
  async function submit(e:React.FormEvent){e.preventDefault();setErr('');setBusy(true);try{const {error}=await supabase.auth.signInWithPassword({email,password});if(error)setErr(error.message);else navigate('/app/account');}catch{setErr('Could not sign in. Please try again.');}finally{setBusy(false);}}
  async function magicLink(){setErr('');setSent(false);if(!email||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){setErr('Enter your email address first.');return;}setBusy(true);try{const {error}=await supabase.auth.signInWithOtp({email,options:{shouldCreateUser:false,emailRedirectTo:`${window.location.origin}/login`}});if(error?.status===429)setErr('Please wait a minute before requesting another link.');else if(error&&error.status&&error.status>=500)setErr('Could not send the sign-in link. Please try again.');else setSent(true);}catch{setErr('Could not send the sign-in link. Please try again.');}finally{setBusy(false);}}
  return <AuthShell title="Sign in" footer={<>New here? <Link className="text-accent" to="/signup">Create an account</Link></>}>
    <Err msg={err||linkError}/>{sent&&<p role="status" className="mb-4 text-sm">If an account exists for {email}, a one-use sign-in link is on its way. Check your email.</p>}
    <form onSubmit={submit} className="space-y-3"><Input type="email" placeholder="Email" aria-label="Email" autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} required/><Input type="password" placeholder="Password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/><Button className="w-full" loading={busy}>Sign in</Button><Button type="button" variant="ghost" className="w-full" disabled={busy} onClick={()=>void magicLink()}>Email me a sign-in link</Button><div className="text-center"><Link className="text-xs text-content-muted" to="/forgot">Forgot password?</Link></div></form>
  </AuthShell>;
}

export function Forgot() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr('');
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/reset`,
    });
    if (error) setErr(error.message);
    else setSent(true);
  }

  return (
    <AuthShell title="Reset password" footer={<Link className="text-accent" to="/login">Back to sign in</Link>}>
      {sent ? (
        <p className="text-sm text-content-muted">If an account exists for {email}, a reset link is on its way.</p>
      ) : (
        <form onSubmit={submit} className="space-y-3">
          <Err msg={err} />
          <Input type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <Button className="w-full">Send reset link</Button>
        </form>
      )}
    </AuthShell>
  );
}

export function Reset({create=false}:{create?:boolean}) {
 const navigate=useNavigate();const {session,loading,linkError,passwordSetupUserId,completePasswordSetup}=useAuth();
 const [password,setPassword]=useState(''),[confirm,setConfirm]=useState(''),[err,setErr]=useState(''),[busy,setBusy]=useState(false);
 async function submit(e:React.FormEvent){e.preventDefault();setErr('');if(password!==confirm){setErr('Passwords must match.');return;}if(!session||loading||linkError||session.user.id!==passwordSetupUserId)return;setBusy(true);try{const {error}=await supabase.auth.updateUser({password});if(error)setErr(error.message);else{completePasswordSetup();navigate('/app/account',{replace:true});}}catch{setErr('Could not save your password. Please try again.');}finally{setBusy(false);}}
 return <AuthShell title={create?'Create your password':'Choose a new password'} footer={<Link className="text-accent" to="/login">Back to sign in</Link>}>
 {loading?<p>Checking your secure link…</p>:!session||linkError||session.user.id!==passwordSetupUserId?<><Err msg={linkError||'Open a valid invitation or password reset link from your email.'}/><Link className="text-accent" to="/forgot">Request a new password link</Link></>:<><Err msg={err}/><form onSubmit={submit} className="space-y-3"><Input aria-label="New password" type="password" placeholder="New password (8+ characters)" autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)} required minLength={8}/><Input aria-label="Confirm password" type="password" placeholder="Confirm password" autoComplete="new-password" value={confirm} onChange={e=>setConfirm(e.target.value)} required/><Button className="w-full" loading={busy}>{create?'Create password':'Update password'}</Button></form></>}
 </AuthShell>;
}
