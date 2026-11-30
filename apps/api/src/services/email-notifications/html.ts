import sanitizeHtml from 'sanitize-html';
import {convert} from 'html-to-text';
const safeStyle=/^(?!.*(?:url|expression|var|attr)\s*\()[a-z0-9#\s.,()%"'\-]+$/i;
const styles=Object.fromEntries(['color','background','background-color','font-family','font-size','font-weight','font-style','line-height','letter-spacing','text-align','text-decoration','text-transform','white-space','word-break','overflow-wrap','width','max-width','min-width','height','max-height','min-height','margin','margin-top','margin-right','margin-bottom','margin-left','padding','padding-top','padding-right','padding-bottom','padding-left','border','border-top','border-right','border-bottom','border-left','border-color','border-width','border-style','border-radius','border-collapse','border-spacing','vertical-align','box-shadow'].map(p=>[p,[safeStyle]]));
export function sanitizeEmailHtml(source:string, rendered=false){
 const limit=rendered?500000:100000;
 if(!source.trim()||source.length>limit)throw Error('HTML must contain content and be at most '+limit.toLocaleString('en-US')+' characters');
 return sanitizeHtml(source,{
  allowedTags:['html','body','div','span','p','br','hr','h1','h2','h3','h4','h5','h6','a','img','table','thead','tbody','tfoot','tr','td','th','caption','colgroup','col','ul','ol','li','strong','b','em','i','u','s','small','sup','sub','blockquote','pre','code'],
  allowedAttributes:{'*':['style','title','align','dir'],a:['href','title'],img:['src','alt','width','height','style'],table:['width','cellpadding','cellspacing','border','role','style','align'],td:['colspan','rowspan','width','height','valign','align','style'],th:['colspan','rowspan','width','height','valign','align','style'],col:['span','width','style']},
  allowedSchemes:['https','http','mailto','tel'],allowedSchemesByTag:{img:['https','data']},allowProtocolRelative:false,
  allowedStyles:{'*':{...styles,display:[/^(?:block|inline|inline-block|table|table-row|table-cell)$/]}},
  nonTextTags:['script','style','textarea','option','noscript','head','iframe','object','embed'],
  transformTags:{'*':(tagName,attribs)=>{
   for(const [key,value] of Object.entries(attribs)){
    if(value.includes('{{')||value.includes('}}')){
     if(tagName==='a'&&key==='href'&&/^{{\s*action_url\s*}}$/.test(value)){attribs[key]='{{action_url}}';continue;}
     throw Error('Placeholders belong in text, or use {{action_url}} as the entire link href');
    }
    if(key==='href'&&tagName==='a'&&!/^(?:https?:\/\/|mailto:|tel:|#)/i.test(value))delete attribs[key];
    if(key==='src'&&tagName==='img'&&!/^(?:https:\/\/|data:image\/(?:png|jpeg|gif|webp);base64,)/i.test(value))delete attribs[key];
   }
   return {tagName,attribs};
  }},
 });
}
export const htmlToPlainText=(html:string)=>convert(html,{wordwrap:false,selectors:[...['h1','h2','h3','h4','h5','h6'].map(selector=>({selector,options:{uppercase:false}})),{selector:'a',options:{hideLinkHrefIfSameAsText:true}},{selector:'img',format:'skip'}],limits:{maxInputLength:500000}});

// Inspect the sanitized tree so discarded markup cannot satisfy the action requirement.
export function hasUsableActionLink(html:string){
 let found=false;
 sanitizeHtml(html,{allowedTags:sanitizeHtml.defaults.allowedTags,allowedAttributes:{a:['href']},exclusiveFilter:frame=>{
  if(frame.tag==='a'&&frame.attribs.href==='{{action_url}}'&&frame.text.trim())found=true;
  return false;
 }});
 return found;
}
