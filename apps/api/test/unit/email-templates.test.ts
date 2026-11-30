import {expect,it} from 'vitest';
import {EMAIL_TEMPLATES,renderEmailTemplate,validateEmailTemplate} from '../../src/services/email-notifications/templates.ts';
it('renders safe HTML and literal replacement values without evaluating nested placeholders',()=>{
 const r=renderEmailTemplate('customer_welcome',{name:'<script>{{email}}</script>',account:'Lab',email:'private@test.local',details:'Ready',action_url:'https://app.test/account'});
 expect(r.html).not.toContain('<script>');expect(r.text).toContain('<script>{{email}}</script>');expect(r.subject).not.toContain('\n');expect(r.html).toContain('href="https://app.test/account"');
});
it('rejects unknown placeholders, header injection and removal of required auth links',()=>{
 expect(()=>validateEmailTemplate('customer_welcome','Hi\nBcc: x','Hello')).toThrow();
 expect(()=>validateEmailTemplate('customer_welcome','Hi {{secret}}','Hello')).toThrow();
 expect(()=>validateEmailTemplate('auth_recovery','Reset','No link')).toThrow();
 expect(()=>validateEmailTemplate('auth_recovery','Reset','Reset: {{action_url}}')).not.toThrow();
});
it('provides separate defaults for all requested message categories',()=>{
 for(const id of ['customer_signup_ops','admin_created_ops','admin_onboarded_ops','admin_invitation','payment_failed','membership_expired','wallet_deposit','order_shipped','claim_resolved','auth_recovery'])expect(EMAIL_TEMPLATES[id]).toBeTruthy();
});

it('keeps credentials and action tokens out of email subjects',()=>{for(const key of ['details','code','action_url'])expect(()=>validateEmailTemplate('admin_invitation',`Invite {{${key}}}`,'{{details}} {{action_url}}')).toThrow();});
