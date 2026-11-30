/** Fragments are never sent on GET: email scanners cannot consume the credential. */
export function customerEmailLink(portalUrl:string,type:string,hash:string){
 if(!['signup','invite','recovery','magiclink','email_change','email'].includes(type)||!hash||hash.length>2048)throw Error('Invalid customer email credential');
 const url=new URL('/email-link',portalUrl);url.hash=new URLSearchParams({type,token_hash:hash}).toString();return url.toString();
}
