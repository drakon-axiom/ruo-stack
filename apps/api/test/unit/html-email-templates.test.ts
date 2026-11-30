import {expect,it} from 'vitest';
import {renderEmailTemplate,validateEmailTemplate,plainTemplateHtml} from '../../src/services/email-notifications/templates.ts';
it('renders edited HTML with escaped values and matching plaintext fallback',()=>{
 const r=renderEmailTemplate('customer_welcome',{name:'<img src=x onerror=alert(1)>',action_url:'https://app.test/email-link#token=a&b=c'},{subject:'Welcome {{name}}',body:'Old body',htmlBody:'<table><tr><td style="color:#123456"><h1>Hello {{name}}</h1><a href="{{action_url}}">Open account</a></td></tr></table>'});
 expect(r.html).toContain('<table>');expect(r.html).toContain('&lt;img');expect(r.html).not.toContain('<img src="x"');expect(r.html).toContain('href="https://app.test/email-link#token=a&amp;b=c"');expect(r.text).toContain('Hello <img');expect(r.text).toContain('https://app.test/email-link#token=a&b=c');expect(r.text).not.toContain('Old body');
});
it('removes active markup and unsafe resource/style URLs',()=>{
 const r=renderEmailTemplate('customer_welcome',{}, {subject:'Hello',body:'Old',htmlBody:'<p onclick="alert(1)" style="background:url(https://evil.test);color:red">Hello</p><script>alert(1)</script><iframe src="https://evil.test"></iframe><a href="javascript:alert(1)">Bad</a><img src="javascript:alert(1)" onerror="alert(1)">'});
 expect(r.html).toContain('Hello');expect(r.html).not.toMatch(/<script|<iframe|onclick|onerror|javascript:|url\(/i);
});
it('rejects dynamic attributes and requires usable authentication actions after sanitizing',()=>{
 for(const htmlBody of ['<img src="https://evil.test/{{code}}">','<a href="https://evil.test/?next={{action_url}}">Open</a>','<p style="color:{{name}}">Hi</p>'])expect(()=>validateEmailTemplate('customer_welcome','Hi','Hello',htmlBody)).toThrow();
 expect(()=>validateEmailTemplate('auth_recovery','Reset','{{action_url}}','<!-- {{action_url}} --><p>No link</p>')).toThrow();
 expect(()=>validateEmailTemplate('auth_recovery','Reset','{{action_url}}','<p>{{action_url}}</p>')).toThrow();
 expect(()=>validateEmailTemplate('auth_recovery','Reset','{{action_url}}','<a href="{{action_url}}">Reset password</a>')).not.toThrow();
});
it('converts legacy plain templates into editable HTML without expanding placeholders',()=>{
 const html=plainTemplateHtml('Hello {{name}}\n{{action_url}}\n<plain>');expect(html).toContain('{{name}}');expect(html).toContain('href="{{action_url}}"');expect(html).toContain('&lt;plain&gt;');
});
it('rejects empty anchors and text that merely describes the required href',()=>{
 for(const html of ['<p>Use href="{{action_url}}" here</p>','<p>Hello</p><a href="{{action_url}}"></a>','<p>Hello</p><a href="{{action_url}}">&nbsp;</a>'])expect(()=>validateEmailTemplate('auth_recovery','Reset','{{action_url}}',html)).toThrow();
});
it('preserves legacy plaintext line breaks in an untouched HTML preview',()=>{
 for(const body of ['Hello {{name}},\n\nReset your password.\n\n{{action_url}}\n\nRUOStack','First line\n\nSecond line\n{{action_url}}']){const values={name:'Person',action_url:'https://app.test/reset'};expect(renderEmailTemplate('auth_recovery',values,{subject:'Reset',body,htmlBody:plainTemplateHtml(body)}).text).toBe(renderEmailTemplate('auth_recovery',values,{subject:'Reset',body}).text);}
});
it('allows real links to expand beyond the authored HTML size limit',()=>{
 const htmlBody='<img src="data:image/png;base64,'+'A'.repeat(99600)+'"><a href="{{action_url}}">Reset</a>';
 expect(()=>renderEmailTemplate('auth_recovery',{action_url:'https://app.test/'+ 'x'.repeat(800)},{subject:'Reset',body:'{{action_url}}',htmlBody})).not.toThrow();
});
